import { useContext, useEffect, useEffectEvent, useRef } from "react"
import { WELCOME_SCREENS, type SetupStep, type WelcomePath } from "@worktable/types/analytics"
import { noteSetupStep, noteWelcomeStep } from "@/lib/screen-views"
import { useDeploymentInfo } from "./use-deployment-info"
import { SetupOrigin } from "./setup-origin"

/** Record a panel once each time it opens. Actions use the same Cloud gate. */
export function useSetupTracking(panel?: SetupStep, app?: string, pending = false) {
  const source = useContext(SetupOrigin)
  const cloud = useDeploymentInfo().data?.capabilities.analyticsChoice === true
  useVisiblePanel(cloud && source && panel ? JSON.stringify([source, panel, app]) : undefined, () => {
    if (panel && source) noteSetupStep(panel, source, app)
  }, pending)
  return (step: SetupStep, selected = app) => {
    if (cloud && source) noteSetupStep(step, source, selected)
  }
}

/** Only an automatic welcome participates, independently of the covered picker. */
export function useWelcomeTracking(role: WelcomePath | null, index: number) {
  const cloud = useDeploymentInfo().data?.capabilities.analyticsChoice === true
  const screen = WELCOME_SCREENS[index]
  const seen = useRef(new Set<string>())
  const finished = useRef(false)
  const key = cloud && role && screen ? role + screen : undefined
  useVisiblePanel(key, () => {
    if (!key || !role || !screen) return
    noteWelcomeStep(screen, role, seen.current.has(key))
    seen.current.add(key)
  })
  return () => {
    if (!cloud || !role || finished.current || document.visibilityState !== "visible") return
    finished.current = true
    noteWelcomeStep("welcome_finished", role)
  }
}

function useVisiblePanel(key: string | undefined, record: () => void, pending = false) {
  const onShown = useEffectEvent(record)
  const last = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!key) {
      last.current = undefined
      return
    }
    // A refresh within a visit must not count the same result twice.
    if (pending) return
    // The next step can open while the person is away in the agent tab.
    const shown = () => {
      if (document.visibilityState !== "visible" || last.current === key) return
      onShown()
      last.current = key
    }
    shown()
    if (last.current === key) return
    document.addEventListener("visibilitychange", shown)
    return () => document.removeEventListener("visibilitychange", shown)
  }, [key, pending])
}
