import { useCallback, useEffect, useRef, useState } from "react"
import {
  errorMessage,
  invoke,
  listenForShellState,
  type BootstrapStatus,
  type UpdaterStatus,
} from "./native"

export interface ShellState {
  bootstrap: BootstrapStatus | null
  updater: UpdaterStatus | null
  /** Set when native status could not be read at all. */
  loadError: string | null
}

/**
 * Native status for the shell. It is read once at start, again whenever
 * native announces a change, and after each action the shell takes. Overlapping
 * requests collapse into one follow-up read, so a burst of changes costs at
 * most two round trips and never renders an older status over a newer one.
 */
export function useShellState() {
  const [state, setState] = useState<ShellState>({
    bootstrap: null,
    updater: null,
    loadError: null,
  })
  const inFlight = useRef<Promise<void> | null>(null)
  const again = useRef(false)

  const refresh = useCallback((): Promise<void> => {
    if (inFlight.current) {
      again.current = true
      return inFlight.current
    }
    const run = async () => {
      do {
        again.current = false
        try {
          const [bootstrap, updater] = await Promise.all([
            invoke<BootstrapStatus>("desktop_bootstrap_state"),
            invoke<UpdaterStatus>("desktop_updater_state"),
          ])
          setState({ bootstrap, updater, loadError: null })
        } catch (error) {
          setState((current) => ({
            ...current,
            loadError: errorMessage(error) || "Desktop status unavailable",
          }))
        }
      } while (again.current)
    }
    inFlight.current = run().finally(() => {
      inFlight.current = null
    })
    return inFlight.current
  }, [])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    // Listen before the first read so a change in between is not missed.
    listenForShellState(() => void refresh())
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch((error) => console.error(errorMessage(error)))
      .finally(() => {
        if (!disposed) void refresh()
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [refresh])

  return { ...state, refresh }
}

let boundaryChecked = false

/**
 * Confirms this page is the trusted shell, then tells native it is ready.
 * Runs once per page load, including under React's development double mount.
 */
export function useTrustBoundary(): void {
  useEffect(() => {
    if (boundaryChecked) return
    boundaryChecked = true
    void (async () => {
      try {
        const identity = await invoke<{
          surface?: string
          nativeCapabilities?: boolean
        }>("desktop_shell_identity")
        if (
          identity.surface !== "trusted-shell" ||
          identity.nativeCapabilities !== true
        )
          throw new Error("Unexpected trusted-shell identity")
        await invoke("desktop_mark_shell_ready")
        document.body.dataset.nativeBoundary = "verified"
      } catch (error) {
        document.body.dataset.nativeBoundary = "error"
        console.error(errorMessage(error) || "Native boundary check failed")
      }
    })()
  }, [])
}
