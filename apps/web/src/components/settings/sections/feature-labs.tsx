import type { ServerSettings } from "@/lib/system-api"
import { LabSwitch } from "./lab-switch"

export function SharedThreadsRow({ settings }: { settings: ServerSettings }) {
  return (
    <LabSwitch
      label="Shared threads"
      description="Invite guests to a thread with a link. Invitations stop working while this is off."
      checked={settings.labs.sharedThreads}
      override={settings.labsOverrides?.sharedThreads}
      variable={
        <>
          WORKTABLE_
          <wbr />
          SHARED_
          <wbr />
          THREADS
        </>
      }
      change={(sharedThreads) => ({ labs: { sharedThreads } })}
    />
  )
}

export function MediaPlayerRow({ settings }: { settings: ServerSettings }) {
  return (
    <LabSwitch
      label="Audio and video"
      description="Play recordings in files, Docs and threads."
      checked={settings.labs.mediaPlayer}
      override={settings.labsOverrides?.mediaPlayer}
      variable={
        <>
          WORKTABLE_
          <wbr />
          VIEWER_
          <wbr />
          MEDIA
        </>
      }
      change={(mediaPlayer) => ({ labs: { mediaPlayer } })}
    />
  )
}
