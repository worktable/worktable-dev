import { useCallback, useEffect, useRef, useState } from "react"
import { ConfirmationDialog, type Confirmation } from "./components"
import {
  ADDRESS_INPUT_ID,
  createCandidate,
  defaultCandidate,
  EMPTY_REMOTE_DRAFT,
  NO_FEEDBACK,
  type CreateCandidate,
  type Feedback,
  type RemoteDraft,
} from "./drafts"
import { Frame } from "./frame"
import {
  errorMessage,
  invoke,
  type BootstrapStatus,
  type Provider,
  type SavedConnection,
  type WorkspaceInspection,
} from "./native"
import { CloudScreen } from "./screens/cloud"
import { LocalScreen } from "./screens/local"
import { ProgressScreen } from "./screens/progress"
import { ProvidersScreen } from "./screens/providers"
import { RecoveryScreen } from "./screens/recovery"
import { RemoteScreen } from "./screens/remote"
import { UpdateScreen } from "./screens/update"
import { useShellState, useTrustBoundary } from "./use-shell-state"
import {
  CANCELLABLE_CLOUD_STATES,
  directionBetween,
  recoveryPlan,
  viewFor,
  type RecoveryAction,
  type View,
} from "./views"

/** An action returns false when there is nothing new to read from native. */
type Action = () => Promise<unknown>

function removalConfirmation(
  status: BootstrapStatus | null,
  onConfirm: () => void
): Omit<Confirmation, "scope"> {
  if (status?.errorCode === "CORRUPT_CONNECTIONS")
    return {
      title: "Reset Desktop setup?",
      description: "The unreadable connection file will be kept for recovery.",
      confirmLabel: "Reset",
      destructive: true,
      onConfirm,
    }
  if (status?.provider === "selfHosted")
    return {
      title: "Forget this server?",
      description: "Its Worktable session on this Mac will be removed.",
      confirmLabel: "Forget",
      destructive: true,
      onConfirm,
    }
  if (status?.provider === "cloud")
    return {
      title: "Remove this Cloud connection?",
      description: "You’ll need to sign in again to reconnect.",
      confirmLabel: "Remove",
      destructive: true,
      onConfirm,
    }
  return {
    title: "Remove this Worktable?",
    description: "Desktop will forget it. Your files won’t change.",
    confirmLabel: "Remove",
    destructive: true,
    onConfirm,
  }
}

export function App() {
  useTrustBoundary()
  const shell = useShellState()
  const { bootstrap, updater, loadError, refresh, retry } = shell
  const view = viewFor(shell)

  // Direction of the last screen change, for the entering animation.
  const [shown, setShown] = useState<{
    view: View
    direction: ReturnType<typeof directionBetween>
  }>({
    view,
    direction: "replace",
  })
  if (shown.view !== view)
    setShown({ view, direction: directionBetween(shown.view, view) })
  const direction = shown.direction

  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateError, setUpdateError] = useState("")
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  // What a confirmation acts on. When the shell shows something else, for
  // example after Change Connection, a failure elsewhere, or status it can no
  // longer read (the last status is kept, but the screen becomes an error),
  // the question closes instead of acting on a connection no longer in view.
  const scope = JSON.stringify([
    view,
    bootstrap?.provider ?? null,
    bootstrap?.connectionProfileId ?? null,
    loadError,
  ])
  if (confirmation && confirmation.scope !== scope) setConfirmation(null)
  const ask = (question: Omit<Confirmation, "scope">) =>
    setConfirmation({ ...question, scope })
  const [recoveryFeedback, setRecoveryFeedback] = useState("")
  const [moreOpen, setMoreOpen] = useState(false)
  const [candidate, setCandidate] = useState<CreateCandidate | null>(null)
  const [openFeedback, setOpenFeedback] = useState<Feedback>(NO_FEEDBACK)
  const [remoteDraft, setRemoteDraft] =
    useState<RemoteDraft>(EMPTY_REMOTE_DRAFT)

  // Leaving a ready Worktable starts setup afresh; a new failure starts with
  // its utilities folded away.
  const stateKey = `${bootstrap?.state}:${bootstrap?.errorCode ?? ""}`
  const [seen, setSeen] = useState({ key: stateKey, state: bootstrap?.state })
  if (seen.key !== stateKey) {
    if (bootstrap?.state === "ready") {
      setOpenFeedback(NO_FEEDBACK)
      setRecoveryFeedback("")
    } else if (
      seen.state === "ready" &&
      bootstrap?.state === "needsSelection"
    ) {
      setCandidate(null)
      setOpenFeedback(NO_FEEDBACK)
    }
    setMoreOpen(false)
    // A question asked about the previous state no longer applies either.
    setConfirmation(null)
    setSeen({ key: stateKey, state: bootstrap?.state })
  }

  // A self-hosted connection left unfinished reopens with its address filled
  // in, once, so clearing the field keeps it clear.
  const unfinished =
    bootstrap?.state === "needsSelection" &&
    bootstrap.provider === "selfHosted" &&
    bootstrap.connectionProfileId
      ? bootstrap.savedConnections?.find(
          (connection) => connection.id === bootstrap.connectionProfileId
        )
      : undefined
  const [prefilledFor, setPrefilledFor] = useState<string | null>(null)
  if (unfinished && prefilledFor !== unfinished.id) {
    setPrefilledFor(unfinished.id)
    if (!remoteDraft.address)
      setRemoteDraft({
        address: unfinished.origin,
        confirmedInsecure: !unfinished.requiresInsecureHttpConfirmation,
        error: "",
      })
  }

  // An update action's failure stands until the update moves on.
  const [updateErrorState, setUpdateErrorState] = useState(updater?.state)
  if (updater?.state !== updateErrorState) {
    setUpdateErrorState(updater?.state)
    setUpdateError("")
  }

  useEffect(() => {
    document.body.dataset.view = view
  }, [view])

  const runAction = useCallback(
    async (
      action: Action,
      onError: (message: string) => void = setRecoveryFeedback
    ) => {
      if (busyRef.current) return
      busyRef.current = true
      setBusy(true)
      try {
        if ((await action()) !== false) await refresh()
      } catch (error) {
        onError(errorMessage(error))
        await refresh()
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    },
    [refresh]
  )

  const runUpdateAction = async (action: Action) => {
    if (updateBusy) return
    setUpdateBusy(true)
    setUpdateError("")
    try {
      await action()
      await refresh()
    } catch (error) {
      setUpdateError(errorMessage(error))
    } finally {
      setUpdateBusy(false)
    }
  }

  const chooseProvider = (provider: Provider | null) =>
    runAction(() => invoke("desktop_select_connection_provider", { provider }))

  const inspect = (path: string) =>
    invoke<WorkspaceInspection>("desktop_inspect_workspace", { path })

  const chooseFolder = () =>
    invoke<string | null>("desktop_choose_workspace_folder")

  const removeConnection = (profileId: string | null) =>
    runAction(async () => {
      setCandidate(null)
      setOpenFeedback(NO_FEEDBACK)
      setRecoveryFeedback("")
      await invoke("desktop_remove_connection", { profileId })
    })

  const confirmRemoveCurrent = () =>
    ask(
      removalConfirmation(
        bootstrap,
        () => void removeConnection(bootstrap?.connectionProfileId ?? null)
      )
    )

  const forgetSaved = (connection: SavedConnection) =>
    ask({
      title: `Forget “${connection.displayName}”?`,
      description: "Its Worktable session on this Mac will be removed.",
      confirmLabel: "Forget",
      destructive: true,
      onConfirm: () =>
        void runAction(() =>
          invoke("desktop_remove_connection", { profileId: connection.id })
        ),
    })

  const finishSaved = (connection: SavedConnection) => {
    setRemoteDraft({
      address: connection.origin,
      confirmedInsecure: !connection.requiresInsecureHttpConfirmation,
      error: "",
    })
    requestAnimationFrame(() => {
      const input = document.getElementById(ADDRESS_INPUT_ID)
      if (!(input instanceof HTMLInputElement)) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }

  const localCandidate =
    candidate ?? (bootstrap ? defaultCandidate(bootstrap) : null)
  const setCreateFeedback = (message: string) =>
    setCandidate((current) => ({
      ...(current ?? localCandidate ?? createCandidate("", null)),
      feedback: { message, tone: "error" },
    }))

  const recoveryAction = (action: RecoveryAction) => {
    switch (action) {
      case "retry":
      case "signIn":
        return runAction(() => {
          setRecoveryFeedback("")
          return invoke("desktop_retry_connection")
        })
      case "restart":
        return runAction(() => {
          setRecoveryFeedback("")
          return invoke("desktop_restart_local_host")
        })
      case "repair":
        return runAction(() => {
          setRecoveryFeedback("")
          return invoke("desktop_repair_local_authority")
        })
      case "openLogs":
        return runAction(async () => {
          await invoke("desktop_open_local_logs")
          return false
        })
      case "checkForUpdates":
        return runAction(() => invoke("desktop_check_for_updates"))
      case "changeConnection":
      case "chooseAnother":
        return runAction(async () => {
          setCandidate(null)
          setOpenFeedback(NO_FEEDBACK)
          setRecoveryFeedback("")
          await invoke("desktop_change_connection")
        })
      case "resetSetup":
      case "remove":
        return confirmRemoveCurrent()
      case "locate":
        return runAction(async () => {
          const path = await chooseFolder()
          if (!path) return false
          const inspection = await inspect(path)
          if (inspection.outcome !== "valid") {
            setRecoveryFeedback(
              inspection.outcome === "reject"
                ? inspection.message
                : "That folder doesn’t contain Worktable."
            )
            return false
          }
          const savedId = bootstrap?.workspace?.id
          if (savedId && inspection.workspace.id !== savedId) {
            setRecoveryFeedback(
              `That folder contains “${inspection.workspace.name}”, not the saved Worktable. Choose another Worktable if you want to switch.`
            )
            return false
          }
          setRecoveryFeedback("")
          await invoke("desktop_start_local_connection", {
            intent: "open",
            path,
          })
        })
    }
  }

  const screen = () => {
    if (view === "ready") return null
    if (view === "update" && updater)
      return (
        <UpdateScreen
          status={updater}
          busy={updateBusy}
          error={updateError}
          direction={direction}
          onInstall={() =>
            void runUpdateAction(() => invoke("desktop_install_update"))
          }
          onRetry={() =>
            void runUpdateAction(() => invoke("desktop_check_for_updates"))
          }
          onDismiss={() =>
            void runUpdateAction(() => invoke("desktop_dismiss_update"))
          }
          onDownload={() =>
            void runUpdateAction(() => invoke("desktop_open_update_download"))
          }
        />
      )
    if (view === "initializing" || view === "progress") {
      const cancellable =
        view === "progress" &&
        CANCELLABLE_CLOUD_STATES.has(bootstrap?.state ?? "")
      return (
        <ProgressScreen
          direction={direction}
          message={
            view === "initializing"
              ? (bootstrap?.message ?? "Checking this computer…")
              : bootstrap?.message || "Preparing Worktable…"
          }
          // Cancelling stays available while the action that started it runs.
          onCancel={
            cancellable
              ? () =>
                  void invoke("desktop_cancel_cloud_connection")
                    .then(refresh)
                    .catch((error) => setRecoveryFeedback(errorMessage(error)))
              : undefined
          }
        />
      )
    }
    if (view === "providers")
      return (
        <ProvidersScreen
          direction={direction}
          busy={busy}
          onChoose={(provider) => void chooseProvider(provider)}
        />
      )
    if (view === "local" && bootstrap && localCandidate)
      return (
        <LocalScreen
          status={bootstrap}
          candidate={localCandidate}
          openFeedback={openFeedback}
          busy={busy}
          direction={direction}
          onBack={() => void chooseProvider(null)}
          onUseExisting={() =>
            void runAction(() => invoke("desktop_use_existing_installation"))
          }
          onChangeLocation={() =>
            void runAction(async () => {
              setOpenFeedback(NO_FEEDBACK)
              const path = await chooseFolder()
              if (!path) return false
              setCandidate(createCandidate(path, await inspect(path)))
              return false
            }, setCreateFeedback)
          }
          onCreate={() =>
            void runAction(async () => {
              if (!localCandidate.path || !localCandidate.valid) return false
              setOpenFeedback(NO_FEEDBACK)
              await invoke("desktop_start_local_connection", {
                intent: localCandidate.intent,
                path: localCandidate.path,
              })
            }, setCreateFeedback)
          }
          onOpenExisting={() =>
            void runAction(
              async () => {
                setOpenFeedback(NO_FEEDBACK)
                const path = await chooseFolder()
                if (!path) return false
                const inspection = await inspect(path)
                if (inspection.outcome === "valid") {
                  await invoke("desktop_start_local_connection", {
                    intent: "open",
                    path,
                  })
                  return
                }
                if (
                  inspection.outcome === "missing" ||
                  inspection.outcome === "empty"
                ) {
                  setOpenFeedback({
                    message:
                      "That folder doesn’t contain Worktable yet. You can create one there instead.",
                    tone: "info",
                  })
                  setCandidate(createCandidate(path, inspection))
                  requestAnimationFrame(() =>
                    document.getElementById("create-workspace")?.focus()
                  )
                  return false
                }
                if (inspection.outcome === "reject")
                  setOpenFeedback({
                    message: inspection.message,
                    tone: "warning",
                  })
                return false
              },
              (message) => setOpenFeedback({ message, tone: "error" })
            )
          }
        />
      )
    if (view === "remote")
      return (
        <RemoteScreen
          savedConnections={bootstrap?.savedConnections ?? []}
          draft={remoteDraft}
          busy={busy}
          direction={direction}
          onDraftChange={setRemoteDraft}
          onBack={() => void chooseProvider(null)}
          onConnect={(origin, insecure) =>
            void runAction(
              () =>
                invoke("desktop_start_self_hosted_connection", {
                  origin,
                  allowInsecureHttp: insecure,
                }),
              (message) =>
                setRemoteDraft((draft) => ({ ...draft, error: message }))
            )
          }
          onOpenSaved={(connection) =>
            void runAction(() =>
              invoke("desktop_start_saved_connection", {
                profileId: connection.id,
              })
            )
          }
          onFinishSaved={finishSaved}
          onForgetSaved={forgetSaved}
        />
      )
    if (view === "cloud")
      return (
        <CloudScreen
          message={bootstrap?.message || "Continue in your browser."}
          signedInBefore={Boolean(bootstrap?.connectionProfileId)}
          canRemove={Boolean(
            bootstrap?.connectionProfileId && bootstrap.canRemoveConnection
          )}
          busy={busy}
          direction={direction}
          onBack={() => void chooseProvider(null)}
          onSignIn={() =>
            void runAction(() =>
              invoke("desktop_start_cloud_connection", { workspaceId: null })
            )
          }
          onRemove={confirmRemoveCurrent}
        />
      )
    // Recovery, including a status native could not report.
    // Without readable status there is no connection to name.
    const provider = (!loadError && bootstrap?.provider) || "local"
    const path =
      provider === "local"
        ? (bootstrap?.workspace?.path ?? bootstrap?.selectedPath ?? "")
        : (bootstrap?.origin ?? "")
    return (
      <RecoveryScreen
        provider={provider}
        message={loadError || recoveryFeedback || bootstrap?.message || ""}
        path={loadError ? "" : path}
        plan={
          loadError
            ? { primary: "retry", secondary: [], utilities: [] }
            : bootstrap
              ? recoveryPlan(bootstrap)
              : { primary: null, secondary: [], utilities: [] }
        }
        busy={busy}
        direction={direction}
        moreOpen={moreOpen}
        onMoreOpenChange={setMoreOpen}
        // Status native could not report is read again, not acted on.
        onAction={(action) =>
          void (loadError
            ? runAction(async () => {
                await retry()
                return false
              })
            : recoveryAction(action))
        }
      />
    )
  }

  return (
    <Frame
      screen={view}
      overlay={
        <ConfirmationDialog
          confirmation={confirmation?.scope === scope ? confirmation : null}
          onClose={() => setConfirmation(null)}
        />
      }
    >
      {screen()}
    </Frame>
  )
}
