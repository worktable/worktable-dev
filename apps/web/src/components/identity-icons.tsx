import { useState, type ReactNode } from "react"
import {
  AGENT_PLATFORMS,
  platformForName,
  type AgentPlatformId,
  type ParticipantRef,
} from "@worktable/types"
import {
  recognitionColor,
  type RecognitionColor,
} from "@worktable/types/recognition"
import { cn } from "@worktable/ui/lib/utils"
import { NamedIcon, resolveIcon } from "@/lib/icons"
import { agentLogoFileForIcon, agentLogoFit } from "@/lib/agent-logos"
import {
  agentLogoFileUrl,
  personPhotoUrl,
  type TileLogo,
  participantInitials,
  recognitionChip,
  recognitionSolid,
} from "@/lib/recognition"
import { useWorkspace } from "@/lib/queries"

// Recognition graphics share one small module already loaded by the sidebar.
// Keep avatars free of Thread schema and image-widget dependencies.
/**
 * An agent's picture: the icon its owner chose, else its platform's logo,
 * else its initials.
 */
export function AgentAvatar({
  name,
  platform,
  icon,
  className,
}: {
  name: string
  platform?: AgentPlatformId
  icon?: string | null
  className?: string
}) {
  // A chosen logo, else a chosen Lucide icon, else the platform's logo.
  const chosenLogo = agentLogoFileForIcon(icon)
  const platformLogo = platform ? AGENT_PLATFORMS[platform]?.logo : null
  const logoFile = chosenLogo ?? (icon ? null : platformLogo)
  const logo = logoFile ? agentLogoFileUrl(logoFile) : null
  const fit = logoFile ? agentLogoFit(logoFile) : null
  const initials = participantInitials(name)
  const fallback = icon && !chosenLogo ? (
    <NamedIcon
      name={icon}
      className="size-[55%]"
      aria-hidden
      fallback={initials}
    />
  ) : (
    initials
  )
  return (
    <span
      data-slot="avatar"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full text-xs font-medium ring-1 ring-border select-none ring-inset",
        className
      )}
      aria-label={name}
      style={(icon && !chosenLogo ? recognitionChip : recognitionSolid)(
        recognitionColor(null, name)
      )}
    >
      {logo ? (
        <AgentLogo
          key={logo}
          src={logo}
          fallback={fallback}
          className={cn(
            fit === "fill" ? "object-cover" : "bg-white object-contain",
            fit === "inset" && "scale-125",
            fit === "pad" && "p-[18%]"
          )}
        />
      ) : (
        fallback
      )}
    </span>
  )
}

/** Logos this tab has drawn: the next place one appears shows it at once. */
const drawnLogos = new Set<string>()

/** Keep initials visible until the local logo loads, or if it cannot load. */
function AgentLogo({
  src,
  fallback,
  className,
}: {
  src: string
  fallback: ReactNode
  className: string
}) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">(() =>
    drawnLogos.has(src) ? "loaded" : "loading"
  )
  return (
    <>
      {state !== "loaded" && fallback}
      {state !== "failed" && (
        <img
          src={src}
          alt=""
          className={cn("absolute inset-0 size-full", className)}
          hidden={state !== "loaded"}
          onLoad={() => {
            drawnLogos.add(src)
            setState("loaded")
          }}
          onError={() => {
            drawnLogos.delete(src)
            setState("failed")
          }}
        />
      )}
    </>
  )
}

/**
 * A person's saved identity, shared by the profile, Threads, and activity:
 * their photo, else their initial on their color.
 */
export function PersonAvatar({
  id,
  name,
  photo,
  size = "sm",
  className,
}: {
  id: string
  name: string
  /** Their photo's hash, from the summary or Threads' presentations. */
  photo?: string | null
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const shape = cn(
    "flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
    size === "md" && "size-8 text-sm",
    size === "lg" && "size-9 text-sm",
    className
  )
  if (photo && failed !== photo) {
    return (
      <img
        src={personPhotoUrl(id, photo)}
        alt={name}
        draggable={false}
        onError={() => setFailed(photo)}
        className={cn(shape, "object-cover outline-1 -outline-offset-1 outline-border")}
      />
    )
  }
  return (
    <span
      className={shape}
      aria-label={name}
      style={recognitionSolid(recognitionColor(null, id))}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  )
}

interface ThreadParticipantAvatarProps {
  participant?: ParticipantRef
  className?: string
}

export function ThreadParticipantAvatar({
  participant,
  className,
}: ThreadParticipantAvatarProps) {
  const workspace = useWorkspace()
  const current = participant
    ? workspace.data?.presentations?.[participant.id]
    : undefined

  if (participant?.kind === "agent") {
    // The directory has the agent's current platform and chosen icon, also
    // for an agent no longer offered as a recipient.
    return (
      <AgentAvatar
        name={current?.name ?? participant.name}
        // A guest's agent has no local platform record. Look up the app
        // in “Ana's ChatGPT” while keeping the full name on the avatar.
        platform={
          current?.platform ??
          platformForName(participant.name.replace(/^\S+'s /, ""))
        }
        icon={current?.icon}
        className={className}
      />
    )
  }

  if (participant?.kind === "human") {
    return (
      <PersonAvatar
        id={current?.id ?? participant.id}
        name={current?.name ?? participant.name}
        photo={current?.photo}
        size="md"
        className={className}
      />
    )
  }

  return (
    <span
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium",
        className
      )}
      aria-label={participant?.name ?? "Unknown participant"}
      style={
        participant
          ? recognitionSolid(recognitionColor(null, participant.id))
          : undefined
      }
    >
      {participant ? participantInitials(participant.name) : "?"}
    </span>
  )
}

const SIZES = {
  // Rounded squares, a quarter of their width: Spaces are places, and only
  // people are round.
  xs: { chip: "size-4 rounded-[4px]", icon: "size-3" },
  sm: { chip: "size-5 rounded-[5px]", icon: "size-3.5" },
  lg: { chip: "size-9 rounded-[9px]", icon: "size-5" },
} as const

/** A Space's icon on its own color, the same for everyone wherever it shows. */
export function SpaceIcon({
  space,
  size = "sm",
  variant = "chip",
  className,
}: {
  space: { id: string; icon?: string; settings?: Record<string, unknown> }
  size?: keyof typeof SIZES
  /** `glyph` draws the icon in its color with no fill behind it. */
  variant?: "chip" | "glyph"
  className?: string
}) {
  const color = recognitionColor(space.settings?.color, space.id)
  const glyph = variant === "glyph"
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center",
        SIZES[size].chip,
        className
      )}
      style={
        glyph
          ? { color: `var(--recognition-${color}-glyph)` }
          : recognitionChip(color)
      }
    >
      {resolveIcon(space.icon, glyph ? "size-4" : SIZES[size].icon)}
    </span>
  )
}

/**
 * A Worktable's mark: its logo, else its initial on its color. Rounded
 * squares, since Worktables are places and only people are round.
 */
export function WorktableTile({
  name,
  color,
  logo,
  className,
}: {
  name: string
  color: RecognitionColor
  logo?: TileLogo | null
  /** Sizes other than the sidebar's 24 px. */
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const tile = cn(
    "flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-[25%] text-xs font-semibold",
    className
  )
  if (logo?.kind === "image" && failed !== logo.src) {
    return (
      <img
        src={logo.src}
        alt=""
        aria-hidden
        draggable={false}
        onError={() => setFailed(logo.src)}
        className={cn(
          tile,
          "object-cover outline-1 -outline-offset-1 outline-border"
        )}
      />
    )
  }
  return (
    <span aria-hidden className={tile} style={recognitionSolid(color)}>
      {logo?.kind === "icon" ? (
        <NamedIcon
          name={logo.icon}
          className="size-[60%]"
          fallback={name.trim().charAt(0).toUpperCase() || "W"}
        />
      ) : (
        name.trim().charAt(0).toUpperCase() || "W"
      )}
    </span>
  )
}
