import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AGENT_PLATFORMS,
  agentConnectionPlatform,
  type AgentAccess,
  type AgentConnection,
  type AutoReply,
} from "@worktable/types"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import { getSpaces } from "@/lib/api"
import { Button } from "@worktable/ui/components/button"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  useResponsiveDialog,
} from "@worktable/ui/components/responsive-dialog"
import { toast } from "@worktable/ui/components/sonner"

import { saveAgentChanges } from "@/lib/agent-connections-api"
import { threadQueryKeys } from "@/lib/threads-queries"
import { AgentAvatar } from "./agent-avatar"
import { AgentSpaces } from "./agent-spaces"
import { AgentFields } from "./agent-fields"
import { AutoReplySetting } from "./auto-reply"
import { useConnectionApp, worksElsewhere } from "@/lib/app-choices"
import { ExternalButton } from "./setup-parts"
import { WorksInSetting } from "./works-in"
import { CloudTaskSetup } from "./cloud-task-setup"

function sameAccess(a: AgentAccess | null, b: AgentAccess | null): boolean {
  return a?.threads === b?.threads && a?.read === b?.read && a?.edit === b?.edit
}

/** Rename an agent, change its picture, change what it may do, or disconnect it. */
export function AgentEditDialog({
  connection,
  autoReply,
  onOpenChange,
  onDisconnect,
  disconnecting = false,
}: {
  connection: AgentConnection | null
  /** Its latest auto-reply, which changes while the dialog is open. */
  autoReply?: AutoReply
  onOpenChange: (open: boolean) => void
  /** Absent when this agent can't be disconnected here. */
  onDisconnect?: () => void
  disconnecting?: boolean
}) {
  const { isMobile } = useResponsiveDialog()
  const queryClient = useQueryClient()
  // A Team member's own agent narrows their access; without Teams, the owner
  // limits any agent the list says can be limited, Link apps included.
  const spaceScoped =
    connection?.ownership === "personal" ||
    (connection?.ownership === undefined && connection?.spaceIds !== undefined)
  const spaces = useQuery({
    queryKey: ["spaces"],
    queryFn: getSpaces,
    enabled: spaceScoped,
  })
  const [spaceIds, setSpaceIds] = useState<string[] | null>(null)
  const [name, setName] = useState("")
  const [icon, setIcon] = useState<string | null>(null)
  const [access, setAccess] = useState<AgentAccess | null>(null)
  // The dialog shows a cloud task's setup steps in place of the agent's fields.
  const [settingUp, setSettingUp] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // Where an app reached through Cloud works, when Cloud can say.
  const app = useConnectionApp(connection)

  useEffect(() => {
    if (!connection) return
    setSpaceIds(connection.spaceIds ?? null)
    setName(connection.displayName)
    setIcon(connection.icon ?? null)
    setAccess(connection.access ?? null)
    setSettingUp(false)
    setConfirming(false)
  }, [connection])

  // Back to the agent once the test reaches it.
  if (settingUp && autoReply?.state === "on") setSettingUp(false)

  const save = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("No agent selected")
      await saveAgentChanges(connection, {
        name,
        icon,
        access,
        ...(spaceScoped ? { spaceIds } : {}),
      })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
      void queryClient.invalidateQueries({ queryKey: ["tokens"] })
      void queryClient.invalidateQueries({ queryKey: threadQueryKeys.root })
      onOpenChange(false)
    },
    onError: (error) =>
      toast.error(
        error instanceof Error ? error.message : "Couldn’t save the agent."
      ),
  })

  if (!connection) return null
  // Only a token made here or a sign-in with access saves changes here.
  const editable =
    connection.authKind === "local-token" ||
    (connection.authKind === "oauth" && connection.access != null)
  const team = connection.ownership !== undefined
  // Spaces save here wherever the list offers them; a Team agent's with its other fields.
  const spacesEditable = spaceScoped && (!team || editable)
  const saves = editable || spacesEditable
  const platformId = agentConnectionPlatform(connection)
  const platform = AGENT_PLATFORMS[platformId]
  const trimmed = name.trim()
  const changed =
    trimmed !== connection.displayName ||
    icon !== (connection.icon ?? null) ||
    !sameAccess(access, connection.access) ||
    (spacesEditable &&
      JSON.stringify(spaceIds) !== JSON.stringify(connection.spaceIds ?? null))
  const canSave =
    trimmed.length > 0 && trimmed.length <= 100 && changed && !save.isPending

  const header = (
    <ResponsiveDialogHeader>
      <AgentAvatar
        name={trimmed || connection.displayName}
        platform={platformId}
        icon={icon}
        className="mb-1 size-10"
      />
      <ResponsiveDialogTitle>{connection.displayName}</ResponsiveDialogTitle>
      <ResponsiveDialogDescription>
        {[platform.name, connection.machine].filter(Boolean).join(" · ")}
      </ResponsiveDialogDescription>
    </ResponsiveDialogHeader>
  )

  if (settingUp && autoReply)
    return (
      <ResponsiveDialog open onOpenChange={onOpenChange}>
        <ResponsiveDialogContent>
          {header}
          <ResponsiveDialogBody>
            <CloudTaskSetup connection={{ ...connection, autoReply }} />
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button variant="outline" onClick={() => setSettingUp(false)}>
              Back
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    )

  return (
    <ResponsiveDialog open onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        {header}
        <ResponsiveDialogBody>
          {app?.worktable && (
            <div className={autoReply ? "mb-3" : "mb-5"}>
              <WorksInSetting app={app} />
            </div>
          )}
          {autoReply && (
            <div className="mb-5">
              <AutoReplySetting
                connection={{ ...connection, autoReply }}
                onSetUp={() => setSettingUp(true)}
                elsewhere={worksElsewhere(app)}
              />
            </div>
          )}
          {editable && (
            <AgentFields
              platform={platformId}
              name={name}
              onNameChange={setName}
              icon={icon}
              onIconChange={setIcon}
              access={access}
              onAccessChange={setAccess}
              alwaysOn={connection.mode === "always-on"}
              autoFocus={!isMobile}
            />
          )}
          {spacesEditable && (
            <div className={editable ? "mt-5" : undefined}>
              <AgentSpaces
                spaces={spaces.data}
                spaceIds={spaceIds}
                onChange={setSpaceIds}
                disabled={save.isPending}
                title={team ? "Space access" : "Spaces"}
                allLabel={
                  team ? "Follow my current and future Space access" : "All Spaces"
                }
              />
              {spaces.isError && (
                <p role="alert" className="mt-2 text-sm text-destructive">
                  Could not load Spaces.
                </p>
              )}
            </div>
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          {connection.link && (
            <ExternalButton
              href={connection.link.manageUrl}
              size="default"
              className="sm:mr-auto"
            >
              Manage in Cloud
            </ExternalButton>
          )}
          {onDisconnect && (
            <Button
              variant="destructive"
              className="sm:mr-auto"
              disabled={disconnecting || save.isPending}
              onClick={() => setConfirming(true)}
            >
              Disconnect
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {saves ? "Cancel" : "Close"}
          </Button>
          {saves && (
            <Button disabled={!canSave} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          )}
        </ResponsiveDialogFooter>
        {/* Nested, so answering it never counts as leaving the dialog. */}
        {onDisconnect && (
          <ConfirmDialog
            open={confirming}
            onOpenChange={(open) => {
              if (!disconnecting) setConfirming(open)
            }}
            title={`Disconnect ${connection.displayName}?`}
            description="It loses access to this Worktable."
            confirmLabel="Disconnect"
            variant="destructive"
            loading={disconnecting}
            loadingLabel="Disconnecting…"
            onConfirm={onDisconnect}
          />
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
