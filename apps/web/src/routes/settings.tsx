import { createFileRoute } from "@tanstack/react-router"
import type { SettingsSectionId } from "@/components/settings/sections"
import { SettingsAddress } from "@/components/settings/settings-address"

interface SettingsSearch {
  /** An unknown section opens the first one. */
  section?: SettingsSectionId
  /** The agent Agents opens at. */
  agent?: string
}

export const Route = createFileRoute("/settings")({
  ssr: false,
  validateSearch: ({ section, agent }): SettingsSearch => ({
    ...(typeof section === "string"
      ? { section: section as SettingsSectionId }
      : {}),
    ...(typeof agent === "string" ? { agent } : {}),
  }),
  component: SettingsAddress,
})
