import { isHosted } from "./hosted.ts"
import { getServerSettings, type ServerSettings } from "./settings-store.ts"

/** Features an owner turns on in Settings → Labs, off until they do. */
export type Lab = keyof ServerSettings["labs"]

const OVERRIDES: Record<Lab, string> = {
  sharedThreads: "WORKTABLE_SHARED_THREADS",
  mediaPlayer: "WORKTABLE_VIEWER_MEDIA",
}

/**
 * Whether a Labs feature is on for this Worktable. Its environment variable
 * overrides the setting for the process. Cloud has no Labs, so there only the
 * environment turns one on.
 */
export function labEnabled(lab: Lab): boolean {
  return labOverride(lab) ?? (!isHosted() && getServerSettings().labs[lab])
}

/** Which Labs settings the environment decides, and what it says. */
export function labOverrides(): Record<Lab, boolean | null> {
  return {
    sharedThreads: labOverride("sharedThreads"),
    mediaPlayer: labOverride("mediaPlayer"),
  }
}

function labOverride(lab: Lab): boolean | null {
  const value = process.env[OVERRIDES[lab]]?.trim().toLowerCase()
  if (value === "1" || value === "true" || value === "on") return true
  if (value === "0" || value === "false" || value === "off") return false
  return null
}
