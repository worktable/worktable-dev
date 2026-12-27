import type { HomePin } from "@worktable/types"
import { CardByline, DocCard, PinChip } from "@/components/home/doc-card"
import { SpaceIcon } from "@/components/spaces/space-icon"
import type { SpaceView } from "@/lib/api"
import { recognitionChip } from "@/lib/recognition"
import { recognitionColor } from "@worktable/types/recognition"

/** One of the reader's own pins. */
export function HomePinCard({
  pin,
  space,
  chip,
  onUnpin,
}: {
  pin: HomePin
  space: SpaceView | undefined
  /** Small, where room is short. */
  chip: boolean
  onUnpin: () => Promise<unknown>
}) {
  const doc = {
    spaceId: pin.spaceId,
    path: pin.path,
    title: pin.title ?? pin.path.split("/").at(-1) ?? pin.path,
    formatId: pin.formatId,
    revision: pin.revision,
    picture: pin.picture,
  }
  const tint = recognitionChip(
    recognitionColor(space?.settings?.color, pin.spaceId)
  )
  const disabled =
    pin.status === "active"
      ? undefined
      : pin.status === "archived"
        ? "Archived"
        : "Missing"
  return chip ? (
    <PinChip doc={doc} tint={tint} disabled={disabled} onUnpin={onUnpin} />
  ) : (
    <DocCard
      doc={doc}
      tint={tint}
      disabled={disabled}
      place={
        <>
          {space && <SpaceIcon space={space} size="xs" />}
          <span className="min-w-0 truncate">{space?.name ?? pin.spaceId}</span>
        </>
      }
      byline={pin.updatedAt && <CardByline at={pin.updatedAt} />}
      onUnpin={onUnpin}
      className="h-45"
    />
  )
}
