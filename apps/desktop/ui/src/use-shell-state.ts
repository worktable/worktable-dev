import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { coalesce } from "./coalesce"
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
  /**
   * Set when native status can't be read, or the shell can't hear about
   * changes to it; either way what is on screen may be out of date.
   */
  loadError: string | null
}

const NOT_FOLLOWING = "Worktable can’t keep this window up to date."

/**
 * Native status for the shell. It is read once at start, again whenever
 * native announces a change, and after each action the shell takes.
 * Overlapping reads collapse into one follow-up (see `coalesce`).
 */
export function useShellState() {
  const [status, setStatus] = useState<{
    bootstrap: BootstrapStatus | null
    updater: UpdaterStatus | null
  }>({ bootstrap: null, updater: null })
  const [readError, setReadError] = useState<string | null>(null)
  const [listenError, setListenError] = useState<string | null>(null)
  const unlisten = useRef<(() => void) | null>(null)
  // Bumped on every mount and unmount.
  const generation = useRef(0)

  const refresh = useMemo(
    () =>
      coalesce(async () => {
        try {
          const [bootstrap, updater] = await Promise.all([
            invoke<BootstrapStatus>("desktop_bootstrap_state"),
            invoke<UpdaterStatus>("desktop_updater_state"),
          ])
          setStatus({ bootstrap, updater })
          setReadError(null)
        } catch (error) {
          setReadError(errorMessage(error) || "Desktop status unavailable")
        }
      }),
    []
  )

  // Listens, then reads, so a change in between is not missed. A
  // subscription that resolves after its mount ended is stopped.
  const follow = useCallback(
    (mine: number) =>
      (unlisten.current
        ? Promise.resolve()
        : listenForShellState(() => void refresh()).then(
            (stop) => {
              if (generation.current !== mine) stop()
              else unlisten.current = stop
              setListenError(null)
            },
            (error: unknown) => {
              console.error(errorMessage(error))
              setListenError(NOT_FOLLOWING)
            }
          )
      ).then(() => refresh()),
    [refresh]
  )

  useEffect(() => {
    generation.current += 1
    void follow(generation.current)
    return () => {
      generation.current += 1
      unlisten.current?.()
      unlisten.current = null
    }
  }, [follow])

  /** Listens again if that failed, then reads status again. */
  const retry = useCallback(() => follow(generation.current), [follow])

  return {
    ...status,
    loadError: listenError ?? readError,
    refresh,
    retry,
  }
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
