import { lazy, Suspense, useState } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { Share2, Users } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { useSpaceSharing } from "@/lib/queries"

export const ShareSpaceDialog = lazy(() => import("./share-space-dialog"))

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
      {waiting > 0 && (
        <span className="absolute -top-1 -right-1 size-2 rounded-full bg-primary" />
      )}
    </span>
  )
}

export function ShareSpaceAction({
  spaceId,
  name,
  mobile,
}: {
  spaceId: string
  name: string
  mobile: boolean
}) {
  // An agent that gathered a Space sends its person here to share it.
  const asked = useSearch({ strict: false, select: (search) => search.share })
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const { shared, available } = useSpaceSharing(spaceId)
  const close = () => {
    setOpen(false)
    if (asked)
      void navigate({
        to: ".",
        search: (search) => ({ ...search, share: undefined }),
        replace: true,
      })
  }
  if (!available) return null
  return (
    <>
      <Button
        size={mobile ? "icon" : "sm"}
        variant={mobile ? "ghost" : shared ? "secondary" : "outline"}
        className={mobile ? "size-11" : "shrink-0"}
        aria-label={
          shared?.waiting
            ? `Share Space, ${shared.waiting} waiting`
            : "Share Space"
        }
        title={shared ? "Shared" : "Share Space"}
        onClick={() => setOpen(true)}
      >
        {shared ? (
          <SharedSpaceMark waiting={shared.waiting} />
        ) : (
          <Share2 className="size-4" />
        )}
        {!mobile && "Share"}
      </Button>
      {(open || asked) && (
        <Suspense fallback={null}>
          <ShareSpaceDialog
            spaceId={spaceId}
            name={name}
            close={close}
          />
        </Suspense>
      )}
    </>
  )
}
