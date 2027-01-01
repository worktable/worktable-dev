import type { PanelStart } from "@/panel/host"

/** Only the Cloud frame starts the app as a guest of one Space. */
export const guestSpace =
  typeof window === "undefined"
    ? undefined
    : (
        window as Window & { WorktablePanel?: { start(): PanelStart } }
      ).WorktablePanel?.start?.()?.guest
