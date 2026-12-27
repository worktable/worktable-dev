import { lazy, Suspense, useEffect, useState } from "react"
import { createFileRoute, Navigate } from "@tanstack/react-router"
import type { SettingsSectionId } from "@/components/settings/sections"
import { isEmbedded } from "@/lib/embedded"
import { openSettings, requestSettingsAgent } from "@/lib/settings-open"

const SettingsPage = lazy(() =>
  import("@/components/settings/settings-dialog").then((module) => ({
    default: module.SettingsPage,
  }))
)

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
  component: isEmbedded ? EmbeddedSettings : SettingsOverHome,
})

/** Settings as a page, which the mobile app opens as it does any other. */
function EmbeddedSettings() {
  const { section, agent } = Route.useSearch()
  const navigate = Route.useNavigate()
  useState(() => requestSettingsAgent(agent))
  return (
    <Suspense fallback={null}>
      <SettingsPage
        section={section}
        onSelect={(next) =>
          void navigate({ search: { section: next }, replace: true })
        }
      />
    </Suspense>
  )
}

/** Everywhere else Settings is a dialog, so its address opens it over Home. */
function SettingsOverHome() {
  const { section, agent } = Route.useSearch()
  // The shell around this page starts listening after this effect has run.
  useEffect(
    () => queueMicrotask(() => openSettings(section, agent)),
    [section, agent]
  )
  return <Navigate to="/" replace />
}
