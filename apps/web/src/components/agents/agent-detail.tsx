import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Check } from "lucide-react"
import {
  AGENT_PLATFORMS,
  DEFAULT_ACCESS_LEVEL,
  type AccessLevel,
  type AgentPlatformId,
  type GrokBotConnection,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Input } from "@worktable/ui/components/input"
import { SettingRow } from "@worktable/ui/components/setting-row"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@worktable/ui/components/popover"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import { activityQueryKeys } from "@/lib/activity"
import {
  approveAgentConnection,
  saveAgentChanges,
  type ListedAgentConnection,
  type ListedAgentInventory,
} from "@/lib/agent-connections-api"
import { useConnectionApp, worksElsewhere } from "@/lib/app-choices"
import { fetchJSON } from "@/lib/http"
import { spacesQueryOptions } from "@/lib/queries"
import type { ConnectionInfo } from "@/lib/system-api"
import { threadQueryKeys } from "@/lib/threads-queries"
import { useDrawerPortal } from "@/hooks/use-drawer-portal"
import { EditMarkButton } from "@/components/edit-mark-button"
import { AccessMenu } from "./agent-access-fields"
import { AgentAvatar } from "./agent-avatar"
import { AgentIconGrid } from "./agent-fields"
import { AgentSpaces } from "./agent-spaces"
import {
  AutoReplyHelp,
  AutoReplySetting,
} from "./auto-reply"
import { pasteInto, pastesPrompt } from "./auto-reply-paste"
import { CloudTaskSetup } from "./cloud-task-setup"
import { GrokBotSetupPanel } from "./grok-bot-setup"
import { managesAccess, removable } from "./agent-removal"
import { CommandBlock, ExternalButton, StatusLine } from "./setup-parts"
import { SetupStep } from "./setup-step"

/** One row of the agent list: a connection, a Grok Bot routine, or both. */
export interface AgentEntry {
  key: string
  connection?: ListedAgentConnection
  grok?: GrokBotConnection
  name: string
  platform: AgentPlatformId
}

/** On a Team, whose agent this is. */
function ownerOf(
  connection: ListedAgentConnection,
  viewer: string | null
): string | undefined {
  if (connection.ownership === "team") return "Team agent"
  if (connection.ownership !== "personal") return undefined
  if (viewer && connection.memberId === viewer) return "Your agent"
  return connection.ownerName ? `${connection.ownerName}’s agent` : undefined
}

function addedOn(iso: string | null, verb = "Added"): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return `${verb} ${date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  })}`
}

/**
 * Everything about one agent, saved as it changes: its picture and name,
 * what it may do, where it works, auto-reply, and Remove.
 */
export function AgentDetail({
  entry,
  info,
  viewer,
  onRemove,
  removing,
  onBack,
  onGrokRemoved,
  onApproved,
}: {
  entry: AgentEntry
  info: ConnectionInfo | undefined
  viewer: string | null
  /** Removes it; while this is its only Worktable, that disconnects it. */
  onRemove: () => void
  removing: boolean
  /** On a phone, back to the list. */
  onBack?: () => void
  onGrokRemoved: () => void
  /** A request was approved: keep it open, wherever it now sorts. */
  onApproved?: () => void
}) {
  if (
    entry.connection?.joinRequestedAt &&
    entry.connection.canApprove
  )
    return (
      <JoinRequestDetail
        entry={entry}
        connection={entry.connection}
        viewer={viewer}
        declining={removing}
        onDecline={onRemove}
        onApproved={onApproved}
        onBack={onBack}
      />
    )
  return (
    <AgentSettings
      entry={entry}
      info={info}
      viewer={viewer}
      onRemove={onRemove}
      removing={removing}
      onBack={onBack}
      onGrokRemoved={onGrokRemoved}
    />
  )
}

function AgentSettings({
  entry,
  info,
  viewer,
  onRemove,
  removing,
  onBack,
  onGrokRemoved,
}: Parameters<typeof AgentDetail>[0]) {
  const queryClient = useQueryClient()
  const { connection, grok } = entry
  const [saved, setSaved] = useState(0)
  // A name that didn't save goes back to the last one that did.
  const [failures, setFailures] = useState(0)
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(0), 1600)
    return () => window.clearTimeout(timer)
  }, [saved])

  // What it is called and looks like belongs to whoever administers it.
  const identityEditable = Boolean(
    connection &&
    connection.canManage !== false &&
    (connection.authKind === "local-token" ||
      (connection.authKind === "oauth" && connection.access != null))
  )
  const team = connection?.ownership !== undefined
  // A Team member's own agent narrows their access; without Teams, the owner
  // limits any agent the list says can be limited, Link apps included.
  const spaceScoped =
    connection?.ownership === "personal" ||
    (connection?.ownership === undefined && connection?.spaceIds !== undefined)
  const spacesEditable =
    spaceScoped &&
    connection?.canManage !== false &&
    (!team || identityEditable)
  const owner = connection?.ownerName
  const onlyOwner =
    team && connection?.ownership === "personal" && !identityEditable && owner
      ? `Only ${owner} can change this.`
      : null

  const save = useMutation({
    mutationFn: (changes: {
      name?: string
      icon?: string | null
      access?: AccessLevel
      spaceIds?: string[] | null
    }) =>
      saveAgentChanges(connection!, {
        name: changes.name ?? connection!.displayName,
        icon: changes.icon !== undefined ? changes.icon : connection!.icon,
        access: changes.access ?? null,
        ...(changes.spaceIds !== undefined
          ? { spaceIds: changes.spaceIds }
          : {}),
      }),
    onSuccess: (_result, changes) => {
      // The list shows the change while it is read again.
      queryClient.setQueriesData<ListedAgentInventory>(
        { queryKey: ["agent-connections"] },
        (inventory) =>
          // Only lists: an app's own agent is cached under the same prefix.
          !inventory || !Array.isArray(inventory.connections)
            ? inventory
            : {
                ...inventory,
                connections: inventory.connections.map((item) =>
                  item.id === connection!.id
                    ? {
                        ...item,
                        ...(changes.name
                          ? {
                              displayName: changes.name,
                              // The list names a sign-in agent as in threads.
                              ...(item.participant
                                ? {
                                    participant: {
                                      ...item.participant,
                                      name: changes.name,
                                    },
                                  }
                                : {}),
                            }
                          : {}),
                        ...(changes.icon !== undefined
                          ? { icon: changes.icon }
                          : {}),
                        ...(changes.access ? { access: changes.access } : {}),
                        ...(changes.spaceIds !== undefined
                          ? { spaceIds: changes.spaceIds }
                          : {}),
                      }
                    : item
                ),
              }
      )
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
      void queryClient.invalidateQueries({ queryKey: ["tokens"] })
      void queryClient.invalidateQueries({ queryKey: threadQueryKeys.root })
      setSaved(Date.now())
    },
    onError: (error) => {
      setFailures((count) => count + 1)
      toast.error(
        error instanceof Error
          ? `Couldn’t save the change. ${error.message}`
          : "Couldn’t save the change."
      )
    },
  })
  // A change shows at once and goes back if it doesn't save.
  const pending = save.isPending ? save.variables : undefined

  return (
    <div className="flex flex-col">
      {onBack ? (
        <div className="mb-3">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
            <ArrowLeft className="size-4" />
            Agents
          </Button>
        </div>
      ) : null}
      <header className="flex items-start gap-3 pb-4">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-medium text-foreground">
            {pending?.name ?? entry.name}
          </h3>
          <p className="truncate text-sm text-muted-foreground">
            {[
              AGENT_PLATFORMS[entry.platform]?.name,
              connection?.machine,
              connection ? ownerOf(connection, viewer) : null,
              connection?.link && !connection.reach ? "Worktable Link" : null,
              connection?.joinRequestedAt
                ? "Waiting for approval"
                : addedOn(connection?.connectedAt ?? null),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <span
          role="status"
          className={cn(
            "flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-opacity",
            saved ? "opacity-100" : "opacity-0"
          )}
        >
          {saved ? (
            <>
              <Check className="size-3.5" aria-hidden />
              Saved
            </>
          ) : null}
        </span>
      </header>

      <NameRow
        entry={entry}
        icon={pending?.icon !== undefined ? pending.icon : connection?.icon}
        // Grok Bot's name is set with its routine below, one editor.
        name={
          identityEditable && connection && !grok
            ? {
                key: `${connection.id}:${connection.displayName}:${failures}`,
                value: pending?.name ?? connection.displayName,
              }
            : null
        }
        iconEditable={identityEditable}
        note={onlyOwner}
        saving={save.isPending}
        // One change at a time: each save sends the name and icon together.
        onIcon={(icon) => save.mutate({ icon })}
        onName={(name) => save.mutate({ name })}
      />

      {/* An owner or admin chooses its access when they approve it. */}
      {connection?.access && !connection.joinRequestedAt ? (
        <DetailRow
          label="Access"
          description={
            (pending?.access ?? connection.access) === "custom"
              ? "It has custom access. Pick a level to replace it."
              : !managesAccess(connection) && team
                ? "Only owners and admins can change this."
                : "What it can do here."
          }
        >
          <AccessMenu
            value={pending?.access ?? connection.access}
            alwaysOn={connection.mode === "always-on"}
            max={connection.maxAccess}
            disabled={
              !managesAccess(connection) ||
              connection.authKind === "agent-registration" ||
              save.isPending
            }
            onChange={(access) => save.mutate({ access })}
          />
        </DetailRow>
      ) : null}

      {connection?.reach ? (
        <WorktablesRow connection={connection} name={entry.name} />
      ) : null}

      {connection && spaceScoped ? (
        <DetailSection title="Spaces" detail="Where it can work.">
          {spacesEditable ? (
            <SpacesSetting
              value={
                pending?.spaceIds !== undefined
                  ? pending.spaceIds
                  : (connection.spaceIds ?? null)
              }
              team={team}
              disabled={save.isPending}
              onChange={(spaceIds) => save.mutate({ spaceIds })}
            />
          ) : (
            <SpacesSummary
              spaceIds={connection.spaceIds ?? null}
              note={onlyOwner}
            />
          )}
        </DetailSection>
      ) : null}

      {/* Its auto-reply can't start before it may work here. */}
      {connection?.autoReply && !connection.joinRequestedAt ? (
        <AutoReplySection connection={connection} />
      ) : null}

      {grok && info ? (
        <DetailSection
          title="Grok Bot"
          detail="How Grok Bot hears from Worktable."
        >
          <GrokBotSetupPanel
            key={grok.connectionId}
            connection={info}
            connectionId={grok.connectionId}
            open
            onRemoved={onGrokRemoved}
          />
        </DetailSection>
      ) : null}

      {connection?.link && !connection.reach ? (
        <DetailRow label="Cloud" description="Cloud holds its sign-in." action>
          <ExternalButton href={connection.link.manageUrl}>
            Manage in Cloud
          </ExternalButton>
        </DetailRow>
      ) : null}

      {connection?.canReconnect ? (
        <ReconnectSection connectionId={connection.id} />
      ) : null}

      {removable(connection) ? (
        <RemoveSection
          name={entry.name}
          removing={removing}
          onRemove={onRemove}
        />
      ) : null}
    </div>
  )
}

/**
 * A member's agent asking to join, as an owner or admin sees it: who and what
 * it is, the access it gets, and Approve or Decline.
 */
function JoinRequestDetail({
  entry,
  connection,
  viewer,
  declining,
  onDecline,
  onApproved,
  onBack,
}: {
  entry: AgentEntry
  connection: ListedAgentConnection
  viewer: string | null
  declining: boolean
  onDecline: () => void
  onApproved?: () => void
  onBack?: () => void
}) {
  const queryClient = useQueryClient()
  const [level, setLevel] = useState<AccessLevel>(DEFAULT_ACCESS_LEVEL)
  const approve = useMutation({
    mutationFn: () => approveAgentConnection(connection, level),
    onSuccess: () => {
      onApproved?.()
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
      void queryClient.invalidateQueries({
        queryKey: activityQueryKeys.pendingIn(),
        exact: true,
      })
    },
    onError: (error) =>
      toast.error(
        error instanceof Error
          ? `Couldn’t approve the agent. ${error.message}`
          : "Couldn’t approve the agent."
      ),
  })
  const busy = approve.isPending || declining
  return (
    <div className="flex flex-col">
      {onBack ? (
        <div className="mb-3">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
            <ArrowLeft className="size-4" />
            Agents
          </Button>
        </div>
      ) : null}
      <header className="flex items-center gap-3 pb-4">
        <AgentAvatar
          name={entry.name}
          platform={entry.platform}
          icon={connection.icon}
          className="size-9 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-medium text-foreground">
            {entry.name}
          </h3>
          <p className="truncate text-sm text-muted-foreground">
            {[
              AGENT_PLATFORMS[entry.platform]?.name,
              connection.machine,
              ownerOf(connection, viewer),
              addedOn(connection.joinRequestedAt ?? null, "Asked"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </header>
      <DetailRow label="Access" description="What it can do once approved.">
        <AccessMenu
          value={level}
          alwaysOn={connection.mode === "always-on"}
          disabled={busy}
          onChange={setLevel}
        />
      </DetailRow>
      <div className="flex items-center gap-2 border-t border-border/60 py-4">
        <Button disabled={busy} onClick={() => approve.mutate()}>
          {approve.isPending ? "Approving…" : "Approve"}
        </Button>
        <Button variant="outline" disabled={busy} onClick={onDecline}>
          {declining ? "Declining…" : "Decline"}
        </Button>
      </div>
    </div>
  )
}

function DetailSection({
  title,
  help,
  detail,
  children,
}: {
  title: string
  /** Its help icon, beside the title. */
  help?: ReactNode
  detail?: string | null
  children: ReactNode
}) {
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 border-t border-border/60 py-4"
    >
      <div className="space-y-0.5">
        <h4 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          {title}
          {help}
        </h4>
        {detail ? (
          <p className="text-sm text-muted-foreground">{detail}</p>
        ) : null}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

/**
 * One setting with its control beside it, as other Settings rows are. A
 * menu or switch takes the row's label as its name; an action button keeps
 * its own.
 */
function DetailRow({
  label,
  description,
  action = false,
  children,
}: {
  label: string
  description?: ReactNode
  /** The control is a button that names itself. */
  action?: boolean
  children: ReactNode
}) {
  return (
    <section aria-label={label} className="border-t border-border/60 py-3">
      <SettingRow label={label} description={description}>
        {action ? <div>{children}</div> : children}
      </SettingRow>
    </section>
  )
}

/**
 * Its name and icon, as General shows the Worktable's: the icon opens the
 * icons and the name is renamed in place. Enter or leaving the field saves,
 * Escape puts it back.
 */
function NameRow({
  entry,
  icon,
  name,
  iconEditable,
  note,
  saving,
  onIcon,
  onName,
}: {
  entry: AgentEntry
  icon: string | null | undefined
  /** The name to edit, or null when it can't be renamed here. */
  name: { key: string; value: string } | null
  iconEditable: boolean
  note: string | null
  saving: boolean
  onIcon: (icon: string | null) => void
  onName: (name: string) => void
}) {
  const id = useId()
  return (
    <section
      aria-label="Name"
      className="flex flex-col gap-1.5 border-t border-border/60 py-3"
    >
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        Name
      </label>
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      <div className="flex max-w-xl items-center gap-3">
        <AgentIcon
          entry={entry}
          icon={icon}
          editable={iconEditable}
          saving={saving}
          onChange={onIcon}
        />
        {name ? (
          <AgentName
            key={name.key}
            id={id}
            value={name.value}
            disabled={saving}
            onSave={onName}
          />
        ) : (
          <Input id={id} value={entry.name} readOnly />
        )}
      </div>
    </section>
  )
}

/** Its picture, which opens the icons when it can be changed. */
function AgentIcon({
  entry,
  icon,
  editable,
  saving,
  onChange,
}: {
  entry: AgentEntry
  icon: string | null | undefined
  editable: boolean
  saving: boolean
  onChange: (icon: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [ref, container] = useDrawerPortal<HTMLSpanElement>()
  const avatar = (
    <AgentAvatar
      name={entry.name}
      platform={entry.platform}
      icon={icon}
      className="size-9"
    />
  )
  if (!editable) return <span className="shrink-0">{avatar}</span>
  return (
    <span ref={ref} className="contents">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<EditMarkButton label="Change Icon" round />}>
          {avatar}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[22rem]"
          container={container}
          data-keeps-escape
        >
          <AgentIconGrid
            platform={entry.platform}
            name={entry.name}
            icon={icon ?? null}
            columns={8}
            onChange={(next) => {
              setOpen(false)
              // One save at a time; the picture stays as it is until then.
              if (next !== (icon ?? null) && !saving) onChange(next)
            }}
          />
        </PopoverContent>
      </Popover>
    </span>
  )
}

/** Its name, renamed in place: Enter or leaving the field saves. */
function AgentName({
  id,
  value,
  disabled,
  onSave,
}: {
  id: string
  value: string
  disabled: boolean
  onSave: (name: string) => void
}) {
  const [draft, setDraft] = useState(value)
  // Escape leaves the field without saving what was typed.
  const cancelled = useRef(false)
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false
      return setDraft(value)
    }
    const name = draft.trim()
    if (!name || name.length > 100) return setDraft(value)
    if (name !== value) onSave(name)
  }
  return (
    <Input
      id={id}
      value={draft}
      // Held while a change saves, without dimming.
      readOnly={disabled}
      data-keeps-escape
      maxLength={100}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur()
        if (event.key === "Escape") {
          // It cancels the rename, and leaves Settings open.
          event.stopPropagation()
          cancelled.current = true
          event.currentTarget.blur()
        }
      }}
    />
  )
}

function SpacesSetting({
  value,
  team,
  disabled,
  onChange,
}: {
  value: string[] | null
  team: boolean
  disabled: boolean
  onChange: (spaceIds: string[] | null) => void
}) {
  const spaces = useQuery(spacesQueryOptions())
  return (
    <>
      <AgentSpaces
        spaces={spaces.data}
        spaceIds={value}
        onChange={onChange}
        disabled={disabled}
        allLabel={
          team ? "Follow my current and future Space access" : "All Spaces"
        }
      />
      {spaces.isError ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          Couldn’t load Spaces.
        </p>
      ) : null}
    </>
  )
}

function SpacesSummary({
  spaceIds,
  note,
}: {
  spaceIds: string[] | null
  note: string | null
}) {
  const spaces = useQuery({
    ...spacesQueryOptions(),
    enabled: spaceIds !== null,
  })
  const names =
    spaceIds === null
      ? "All Spaces"
      : spaces.data
          ?.filter((space) => spaceIds.includes(space.id))
          .map((space) => space.name)
          .join(", ") ||
        `${spaceIds.length} ${spaceIds.length === 1 ? "Space" : "Spaces"}`
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="text-foreground">{names}</span>
      {note ? (
        <span className="text-xs text-muted-foreground">{note}</span>
      ) : null}
    </div>
  )
}

/** What Cloud keeps once for every Worktable the agent is in, or will once set up there. */
function cloudAutoReplyDetail(on: boolean): string {
  return on ? "Covers all its Worktables." : "Set up once for all its Worktables."
}

function AutoReplySection({
  connection,
}: {
  connection: ListedAgentConnection
}) {
  const [settingUp, setSettingUp] = useState(false)
  const autoReply = connection.autoReply!
  // Whether the app works elsewhere matters only while auto-reply can be
  // turned on here, so only then is Cloud asked.
  const app = useConnectionApp(connection, pastesPrompt(connection))
  const elsewhere = worksElsewhere(app)
  // Back to the agent once the test reaches it.
  if (settingUp && autoReply.state === "on") setSettingUp(false)
  return (
    <DetailSection
      title="Auto-reply"
      help={<AutoReplyHelp connection={connection} />}
      // Where to paste its prompt, for whoever runs it; or that Cloud keeps
      // it once for all its Worktables.
      detail={
        autoReply.cloud
          ? cloudAutoReplyDetail(autoReply.cloud.on)
          : !settingUp && pastesPrompt(connection, elsewhere)
            ? pasteInto(connection)
            : null
      }
    >
      {settingUp ? (
        <div className="flex flex-col gap-3">
          <CloudTaskSetup connection={connection} />
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSettingUp(false)}
            >
              Back
            </Button>
          </div>
        </div>
      ) : (
        <AutoReplySetting
          connection={connection}
          onSetUp={() => setSettingUp(true)}
          elsewhere={elsewhere}
          plain
        />
      )}
    </DetailSection>
  )
}

function ReconnectSection({ connectionId }: { connectionId: string }) {
  const queryClient = useQueryClient()
  const reconnect = useMutation({
    mutationFn: () =>
      fetchJSON(
        `/api/team/agents/${encodeURIComponent(connectionId)}/reconnect`,
        { method: "POST" }
      ),
    onSuccess: () => {
      toast.success("Sign in again from your agent to finish reconnecting.")
      void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
    },
    onError: (error) =>
      toast.error(
        error instanceof Error ? error.message : "Couldn’t reconnect the agent."
      ),
  })
  return (
    <DetailRow label="Reconnect" description="It was signed out." action>
      <Button
        variant="outline"
        size="sm"
        disabled={reconnect.isPending}
        onClick={() => reconnect.mutate()}
      >
        Reconnect
      </Button>
    </DetailRow>
  )
}

/** Remove, asking once in place. */
function RemoveSection({
  name,
  removing,
  onRemove,
}: {
  name: string
  removing: boolean
  onRemove: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  return (
    <DetailRow
      action
      label="Remove"
      description={
        confirming
          ? `Remove ${name}? It loses access right away.`
          : "It loses access right away."
      }
    >
      {confirming ? (
        <div
          role="group"
          aria-label={`Remove ${name}?`}
          className="flex items-center gap-2"
        >
          <Button
            variant="destructive"
            size="sm"
            disabled={removing}
            onClick={onRemove}
          >
            {removing ? "Removing…" : "Remove"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={removing}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="text-destructive"
          onClick={() => setConfirming(true)}
        >
          Remove Agent
        </Button>
      )}
    </DetailRow>
  )
}

/** "Northwind, Ana’s Worktable and Acme". */
function listed(names: string[]): string {
  if (names.length < 2) return names[0] ?? ""
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/** How an agent connected straight here moves to Cloud, by its app; null when it can't. */
function moveKind(
  platform: AgentPlatformId
): "login" | "connector" | "address" | null {
  if (["codex", "claude-code", "chatgpt-desktop"].includes(platform))
    return "login"
  if (["chatgpt", "claude", "claude-desktop"].includes(platform))
    return "connector"
  // Paired agents stay with each Worktable they're paired with.
  if (["openclaw", "hermes", "grok-bot", "other"].includes(platform))
    return null
  return "address"
}

/**
 * The Worktables the agent works in. One Cloud keeps is managed there; one
 * connected here alone can be added to the rest, and keeps its name, picture,
 * access and history.
 */
function WorktablesRow({
  connection,
  name,
}: {
  connection: ListedAgentConnection
  name: string
}) {
  const reach = connection.reach!
  const names = reach.worktables
  const kind =
    !reach.cloudUrl && names.length === 1 && reach.cloudMcpUrl
      ? moveKind(connection.platform)
      : null
  const [adding, setAdding] = useState(false)
  const start = useMutation({
    mutationFn: () =>
      fetchJSON(
        `/api/agent-connections/${encodeURIComponent(connection.id)}/add-to-worktables`,
        { method: "POST" }
      ),
    onSuccess: () => setAdding(true),
    onError: (error) =>
      toast.error(
        error instanceof Error ? error.message : "Couldn’t reach Worktable Cloud."
      ),
  })
  if (adding && kind)
    return (
      <DetailSection
        title="Add to Your Worktables"
        detail="It keeps its name, picture, access and history."
      >
        <ol className="space-y-1">
          {kind === "login" ? (
            <>
              <SetupStep
                number={1}
                title={`Run this on ${connection.machine ?? "its computer"}`}
              >
                <CommandBlock value="worktable login" />
              </SetupStep>
              <SetupStep number={2} title={`Start a new ${name} session`} />
            </>
          ) : kind === "connector" ? (
            <>
              <SetupStep number={1} title={`Add Worktable in ${name} again`}>
                <CommandBlock value={reach.cloudMcpUrl!} />
              </SetupStep>
              <SetupStep number={2} title="Remove the one you added before" />
            </>
          ) : (
            <>
              <SetupStep number={1} title={`Change its address in ${name}`}>
                <CommandBlock value={reach.cloudMcpUrl!} />
              </SetupStep>
              <SetupStep number={2} title={`Sign in when ${name} asks`} />
            </>
          )}
        </ol>
        <StatusLine waiting className="mt-1">
          Waiting for {name}…
        </StatusLine>
        <div className="mt-3">
          <Button variant="outline" size="sm" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </div>
      </DetailSection>
    )
  return (
    <DetailRow
      label="Worktables"
      description={names.length === 1 ? `Only ${names[0]}` : listed(names)}
      action={Boolean(reach.cloudUrl || kind)}
    >
      {reach.cloudUrl ? (
        <ExternalButton href={reach.cloudUrl}>Manage in Cloud</ExternalButton>
      ) : kind ? (
        <Button
          variant="outline"
          size="sm"
          disabled={start.isPending}
          onClick={() => start.mutate()}
        >
          Add to Your Worktables
        </Button>
      ) : null}
    </DetailRow>
  )
}
