import { lazy, Suspense, useEffect, useState } from "react"
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router"
import { isEmbedded } from "@/lib/embedded"
import { openSettings, requestSettingsAgent } from "@/lib/settings-open"

const SettingsPage = lazy(() =>
  import("@/components/settings/settings-dialog").then((module) => ({
    default: module.SettingsPage,
  }))
)

/** What the address of Settings shows. */
export function SettingsAddress() {
  return isEmbedded ? <EmbeddedSettings /> : <SettingsOverHome />
}

/** Settings as a page, which the mobile app opens as it does any other. */
function EmbeddedSettings() {
  const { section, agent } = useSearch({ from: "/settings" })
  const navigate = useNavigate({ from: "/settings" })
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
  const { section, agent } = useSearch({ from: "/settings" })
  // The shell around this page starts listening after this effect has run.
  useEffect(
    () => queueMicrotask(() => openSettings(section, agent)),
    [section, agent]
  )
  return <Navigate to="/" replace />
}
