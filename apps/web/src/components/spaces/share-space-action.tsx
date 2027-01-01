import { lazy } from "react"
import { Users } from "lucide-react"
import { AvatarGroup, AvatarGroupCount } from "@worktable/ui/components/avatar"
import { Button } from "@worktable/ui/components/button"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { useSpaceSharing } from "@/lib/queries"

export const ShareSpaceDialog = lazy(() => import("./share-space-dialog"))

const waitingDot = "absolute size-2 rounded-full bg-primary"

export function SharedSpaceMark({ waiting }: { waiting?: number }) {
  if (waiting === undefined) return null
  const label = waiting ? `Shared, ${waiting} waiting` : "Shared"
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="pointer-events-none relative inline-flex shrink-0 text-muted-foreground"
    >
      <Users className="size-4" />
      {waiting > 0 && <span className={`${waitingDot} -top-1 -right-1`} />}
    </span>
  )
}

/** Who is in a shared Space, on its page. Pressing it opens Share. */
export function SharedWith({
  spaceId,
  max,
  onOpen,
}: {
  spaceId: string
  /** Faces shown before the rest become a count. */
  max: number
  onOpen: () => void
}) {
  const { shared } = useSpaceSharing(spaceId)
  if (!shared) return null
  const { guests, waiting } = shared
  const names = new Intl.ListFormat("en").format(guests.map(({ name }) => name))
  const label = [
    names ? `Shared with ${names}` : "Shared",
    waiting && `${waiting} waiting`,
  ]
    .filter(Boolean)
    .join(", ")
  const shown = guests.slice(0, guests.length > max ? max - 1 : max)
  return (
    <Button
      variant="ghost"
      className="px-2 text-muted-foreground max-md:h-11"
      aria-label={label}
      title={label}
      onClick={onOpen}
    >
      <span className="relative">
        {shown.length ? (
          <AvatarGroup>
            {shown.map(({ id, name }) => (
              <span key={id} data-slot="avatar" className="rounded-full">
                <ThreadParticipantAvatar
                  participant={{ kind: "human", id: `guest:${id}`, name }}
                  className="size-7 text-xs"
                />
              </span>
            ))}
            {guests.length > shown.length && (
              <AvatarGroupCount className="size-7 text-xs tabular-nums">
                +{guests.length - shown.length}
              </AvatarGroupCount>
            )}
          </AvatarGroup>
        ) : (
          <Users />
        )}
        {waiting > 0 && (
          <span className={`${waitingDot} -top-0.5 -right-0.5`} />
        )}
      </span>
    </Button>
  )
}
