import { useEffect, useRef, useState, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Check } from "lucide-react"
import {
  AGENT_PLATFORMS,
  isAccessLevel,
  type AccessLevel,
  type AgentPlatformId,
  type GrokBotConnection,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@worktable/ui/components/popover"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import {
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
import { LEVELS } from "./access-levels"
import { AgentAvatar } from "./agent-avatar"
import { AgentIconGrid } from "./agent-fields"
import { AgentSpaces } from "./agent-spaces"
import { AutoReplySetting } from "./auto-reply"
import { CloudTaskSetup } from "./cloud-task-setup"
import { GrokBotSetupPanel } from "./grok-bot-setup"
import { ExternalButton } from "./setup-parts"

/** One row of the agent list: a connection, a Grok Bot routine, or both. */
export interface AgentEntry {
  key: string
  connection?: ListedAgentConnection
  grok?: GrokBotConnection
  name: string
  platform: AgentPlatformId
}

/** Who may change an agent's access or remove it; off Teams, whoever manages it. */
function managesAccess(connection: ListedAgentConnection): boolean {
  return connection.canManageAccess ?? connection.canManage !== false
}

/** Whether Remove applies: a Link app's sign-in is Cloud's. */
function removable(connection: ListedAgentConnection | undefined) {
  return Boolean(connection && !connection.link && managesAccess(connection))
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

function addedOn(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return `Added ${date.toLocaleDateString(undefined, {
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
}) {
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
    <div className="@container flex flex-col">
      {onBack ? (
        <div className="mb-3">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
            <ArrowLeft className="size-4" />
            Agents
          </Button>
        </div>
      ) : null}
      <header className="flex items-center gap-4 pb-4">
        <AgentIcon
          entry={entry}
          icon={pending?.icon !== undefined ? pending.icon : connection?.icon}
          editable={identityEditable}
          // One change at a time: each save sends the name and icon together.
          disabled={save.isPending}
          onChange={(icon) => save.mutate({ icon })}
        />
        <div className="min-w-0 flex-1">
          {/* Grok Bot's name is set with its routine below, one editor. */}
          {identityEditable && connection && !grok ? (
            <AgentName
              key={`${connection.id}:${connection.displayName}:${failures}`}
              value={pending?.name ?? connection.displayName}
              disabled={save.isPending}
              onSave={(name) => save.mutate({ name })}
            />
          ) : (
            <h3 className="truncate text-lg leading-tight font-semibold">
              {entry.name}
            </h3>
          )}
          <p className="truncate text-sm text-muted-foreground">
            {[
              AGENT_PLATFORMS[entry.platform]?.name,
              connection?.machine,
              connection ? ownerOf(connection, viewer) : null,
              connection?.link ? "Worktable Link" : null,
              addedOn(connection?.connectedAt ?? null),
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

      {connection?.access ? (
        <DetailSection title="Access" detail="What it can do here.">
          <AccessChoices
            name={entry.name}
            value={pending?.access ?? connection.access}
            alwaysOn={connection.mode === "always-on"}
            disabled={
              !managesAccess(connection) ||
              connection.authKind === "agent-registration" ||
              save.isPending
            }
            onChange={(access) => save.mutate({ access })}
          />
          {!managesAccess(connection) && team ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Only owners and admins can change this.
            </p>
          ) : null}
        </DetailSection>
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

      {connection?.autoReply ? (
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

      {connection?.link ? (
        <DetailSection title="Cloud" detail="Cloud holds its sign-in.">
          <div>
            <ExternalButton href={connection.link.manageUrl}>
              Manage in Cloud
            </ExternalButton>
          </div>
        </DetailSection>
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

function DetailSection({
  title,
  detail,
  children,
}: {
  title: string
  detail: string
  children: ReactNode
}) {
  return (
    <section
      aria-label={title}
      className="grid gap-3 border-t border-border/60 py-4 @xl:grid-cols-[11rem_minmax(0,1fr)] @xl:gap-6"
    >
      <div>
        <h4 className="text-sm font-medium text-foreground">{title}</h4>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

/** Its picture, which opens the icons when it can be changed. */
function AgentIcon({
  entry,
  icon,
  editable,
  disabled,
  onChange,
}: {
  entry: AgentEntry
  icon: string | null | undefined
  editable: boolean
  disabled: boolean
  onChange: (icon: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [ref, container] = useDrawerPortal<HTMLSpanElement>()
  const avatar = (
    <AgentAvatar
      name={entry.name}
      platform={entry.platform}
      icon={icon}
      className="size-12"
    />
  )
  if (!editable) return avatar
  return (
    <span ref={ref} className="contents">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label="Change Icon"
              title="Change Icon"
              disabled={disabled}
              className="shrink-0 rounded-full outline-none hover:ring-2 hover:ring-border focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          }
        >
          {avatar}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[22rem]"
          container={container}
        >
          <AgentIconGrid
            platform={entry.platform}
            name={entry.name}
            icon={icon ?? null}
            columns={8}
            onChange={(next) => {
              setOpen(false)
              if (next !== (icon ?? null)) onChange(next)
            }}
          />
        </PopoverContent>
      </Popover>
    </span>
  )
}

/** Its name, renamed in place: Enter or leaving the field saves. */
function AgentName({
  value,
  disabled,
  onSave,
}: {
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
    <input
      aria-label="Name"
      value={draft}
      disabled={disabled}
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
      className="-ml-1.5 w-full max-w-md truncate rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-lg leading-tight font-semibold text-foreground outline-none hover:border-border focus:border-ring focus:bg-background"
    />
  )
}

/** The three levels as cards; Custom checks none until one is picked. */
function AccessChoices({
  name,
  value,
  alwaysOn,
  disabled,
  onChange,
}: {
  name: string
  value: string
  alwaysOn: boolean
  disabled: boolean
  onChange: (level: AccessLevel) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label={`Access for ${name}`}
      className="grid gap-2"
    >
      {LEVELS.map((level) => {
        const locked = alwaysOn && level.value === "read-only"
        const checked = value === level.value
        return (
          <label
            key={level.value}
            className={cn(
              "flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors",
              checked ? "border-primary bg-surface-selected" : "border-border",
              disabled || locked
                ? "cursor-default opacity-70"
                : "cursor-pointer hover:bg-surface-hover"
            )}
          >
            <input
              type="radio"
              name={`access-${name}`}
              value={level.value}
              checked={checked}
              disabled={disabled || locked}
              onChange={() => {
                if (isAccessLevel(level.value) && !checked)
                  onChange(level.value)
              }}
              className="mt-1 accent-primary"
            />
            <span className="flex flex-col">
              <span className="text-sm text-foreground">{level.label}</span>
              <span className="text-xs text-muted-foreground">
                {locked ? "Always-on agents need to reply" : level.detail}
              </span>
            </span>
          </label>
        )
      })}
      {value === "custom" ? (
        <p className="text-xs text-muted-foreground">
          It has custom access. Pick a level to replace it.
        </p>
      ) : null}
    </div>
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

function AutoReplySection({
  connection,
}: {
  connection: ListedAgentConnection
}) {
  const [settingUp, setSettingUp] = useState(false)
  const autoReply = connection.autoReply!
  // Whether the app works elsewhere matters only while auto-reply can be
  // turned on here, so only then is Cloud asked.
  const canTurnOn =
    autoReply.state === "off" &&
    (autoReply.kind === "chat" || autoReply.kind === "session")
  const app = useConnectionApp(connection, canTurnOn)
  // Back to the agent once the test reaches it.
  if (settingUp && autoReply.state === "on") setSettingUp(false)
  return (
    <DetailSection
      title="Auto-reply"
      detail="Answers messages and comments without you."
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
          elsewhere={worksElsewhere(app)}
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
    <DetailSection title="Reconnect" detail="It was signed out.">
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={reconnect.isPending}
          onClick={() => reconnect.mutate()}
        >
          Reconnect
        </Button>
      </div>
    </DetailSection>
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
    <DetailSection title="Remove" detail="It loses access right away.">
      {confirming ? (
        <div
          role="group"
          aria-label={`Remove ${name}?`}
          className="flex flex-wrap items-center gap-2"
        >
          <span className="text-sm text-foreground">Remove {name}?</span>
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
        <div>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive"
            onClick={() => setConfirming(true)}
          >
            Remove Agent
          </Button>
        </div>
      )}
    </DetailSection>
  )
}
