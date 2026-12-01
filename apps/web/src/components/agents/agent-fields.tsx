import { useId } from "react"
import {
  AGENT_PLATFORMS,
  type AccessLevel,
  type AgentAccess,
  type AgentPlatformId,
} from "@worktable/types"
import { Input } from "@worktable/ui/components/input"
import { cn } from "@worktable/ui/lib/utils"

import {
  IconSearchGrid,
  type IconSearchMark,
} from "@/components/icon-search-grid"
import { AGENT_LOGO_CHOICES } from "@/lib/agent-logo-choices"
import { AccessMenu } from "./agent-access-fields"
import { AgentAvatar, agentLogoUrl } from "./agent-avatar"

const LOGO_MARKS: IconSearchMark[] = AGENT_LOGO_CHOICES.map((logo) => ({
  key: logo.key,
  label: logo.name,
  keywords: logo.keywords,
  node: <AgentAvatar name={logo.name} icon={logo.key} className="size-6" />,
}))

/** An agent's name, icon and, when asked for, access, as its owner sets them. */
export function AgentFields({
  platform,
  name,
  onNameChange,
  icon,
  onIconChange,
  access,
  onAccessChange,
  alwaysOn,
  autoFocus,
}: {
  platform: AgentPlatformId
  name: string
  onNameChange: (name: string) => void
  icon: string | null
  onIconChange: (icon: string | null) => void
  access?: AgentAccess | null
  onAccessChange?: (level: AccessLevel) => void
  alwaysOn?: boolean
  autoFocus?: boolean
}) {
  const id = useId()
  const platformName = (AGENT_PLATFORMS[platform] ?? AGENT_PLATFORMS.other).name
  const platformLabel = agentLogoUrl(platform)
    ? `${platformName} logo`
    : "Initials"
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <label
          htmlFor={`${id}-name`}
          className="text-sm font-medium text-foreground"
        >
          Name
        </label>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={100}
          onChange={(event) => onNameChange(event.target.value)}
          autoFocus={autoFocus}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-foreground">Icon</span>
        <IconSearchGrid
          selected={icon}
          onSelect={onIconChange}
          columns={9}
          className="max-h-40"
          marks={LOGO_MARKS}
          leading={
            <button
              type="button"
              onClick={() => onIconChange(null)}
              title={platformLabel}
              aria-label={platformLabel}
              aria-pressed={icon === null}
              className={cn(
                "flex size-8 items-center justify-center rounded-md transition-colors duration-150",
                icon === null ? "bg-surface-selected" : "hover:bg-accent"
              )}
            >
              <AgentAvatar
                name={name.trim() || platformName}
                platform={platform}
                className="size-6"
              />
            </button>
          }
        />
      </div>
      {access && onAccessChange ? (
        <AccessMenu
          value={access}
          onChange={onAccessChange}
          alwaysOn={alwaysOn}
        />
      ) : null}
    </div>
  )
}
