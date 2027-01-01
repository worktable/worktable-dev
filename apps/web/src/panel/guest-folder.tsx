import { useParams } from "@tanstack/react-router"
import { Plus } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { SpaceNewMenu } from "@/components/spaces/space-new-menu"
import { folderLabel } from "@/lib/space-files"
import { useSetPageMeta } from "@/hooks/use-page-meta"
import { useEffect } from "react"
import FolderPage from "@/components/spaces/folder-page"

export default function GuestFolder() {
  const { spaceId, _splat } = useParams({ from: "/spaces/$spaceId/folders/$" })
  const setMeta = useSetPageMeta()
  useEffect(() => {
    setMeta({ titleOverride: _splat ? folderLabel(_splat) : "Files" })
    return () => setMeta(null)
  }, [_splat, setMeta])
  return <FolderPage spaceId={spaceId} folder={_splat ?? ""} />
}

export function FolderActions() {
  // The shell can move to the folder before its route has finished loading.
  const params = useParams({
    from: "/spaces/$spaceId/folders/$",
    shouldThrow: false,
  })
  if (!params) return null
  const { spaceId, _splat } = params
  return (
    <SpaceNewMenu
      spaceId={spaceId}
      folder={_splat ?? ""}
      trigger={
        <Button
          size="icon"
          variant="ghost"
          className="size-11 text-primary-text"
          aria-label="New"
        >
          <Plus />
        </Button>
      }
    />
  )
}
