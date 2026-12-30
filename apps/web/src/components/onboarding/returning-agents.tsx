import { useState, type ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Plus } from "lucide-react"
import { cn } from "@worktable/ui/lib/utils"
import { platformForName, type AgentPlatformId } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Callout } from "@worktable/ui/components/callout"
import { Checkbox } from "@worktable/ui/components/checkbox"
import { AgentAvatar } from "@/components/identity-icons"
import {
  addAgentsHere,
  moveAppHere,
  SETUP_CHOICES,
  type AppChoices,
  type AppFamily,
  type Returning,
} from "@/lib/app-choices"
import { useSetupTracking } from "@/hooks/use-setup-tracking"
import { StepHeading } from "./onboarding-shared"

/** The logo for an app Cloud knows only by its family, such as Grok. */
const FAMILY_PLATFORM: Record<AppFamily, AgentPlatformId> = {
  chatgpt: "chatgpt",
  claude: "claude",
  grok: "grok-bot",
  muse: "muse",
}

// Settings → Agents' rows, in size, type and highlight.
const ROW =
  "group flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-2 text-left"
const HOVER =
  "cursor-pointer transition-colors duration-180 outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/50 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50"

function Row({
  name,
  family,
  detail,
  control,
  choosing,
}: {
  name: string
  family: AppFamily | null
  detail?: string
  control?: ReactNode
  /** A row whose checkbox the whole row turns. */
  choosing?: boolean
}) {
  const named = platformForName(name)
  const platform = named === "other" && family ? FAMILY_PLATFORM[family] : named
  const Element = choosing ? "label" : "div"
  return (
    <Element className={cn(ROW, choosing && HOVER)}>
      <AgentAvatar name={name} platform={platform} className="size-9" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">
          {name}
        </span>
        {detail ? (
          <span className="block truncate text-xs text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {control}
    </Element>
  )
}

/** Agents grouped as Settings groups them, headed only when there are two. */
function Groups({
  groups,
}: {
  groups: Array<{ heading: string; rows: ReactNode[] }>
}) {
  const shown = groups.filter((group) => group.rows.length > 0)
  return (
    <>
      {shown.map((group) => (
        <div key={group.heading} className="flex flex-col gap-0.5">
          {shown.length > 1 ? (
            <h2 className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">
              {group.heading}
            </h2>
          ) : null}
          {group.rows}
        </div>
      ))}
    </>
  )
}

interface ReturningAgentsProps {
  returning: Returning
  onConnectAnother: () => void
  onContinue: () => void
  onBack?: () => void
}

export function ReturningAgentsStep({
  returning,
  onConnectAnother,
  onContinue,
  onBack,
}: ReturningAgentsProps) {
  const items = returning.kind === "agents" ? returning.agents : returning.apps
  const allHere = items.every((item) =>
    "key" in item ? item.here : item.worktable?.here
  )
  const track = useSetupTracking(
    allHere ? "existing_here_shown"
      : returning.kind === "agents" ? "existing_agents_shown" : "existing_apps_shown"
  )
  const queryClient = useQueryClient()
  const keep = (choices: AppChoices) =>
    queryClient.setQueryData(SETUP_CHOICES, choices)
  // Every agent not here yet starts chosen.
  const [unchosen, setUnchosen] = useState<Set<string>>(() => new Set())
  const add = useMutation({
    mutationFn: addAgentsHere,
    onError: () => track("agents_add_failed"),
    onSuccess: (choices) => {
      keep(choices)
      track("agents_added")
      onContinue()
    },
  })
  const move = useMutation({
    mutationFn: moveAppHere,
    onSuccess: (choices) => {
      keep(choices)
      track("app_moved")
    },
    onError: () => track("app_move_failed"),
  })
  // Leaving mid-save would let the save move setup on from elsewhere.
  const saving = add.isPending || move.isPending

  const chosen =
    returning.kind === "agents"
      ? returning.agents
          .filter((agent) => !agent.here && !unchosen.has(agent.key))
          .map((agent) => agent.key)
      : []

  return (
    <>
      <StepHeading
        title={
          allHere
            ? "Your agents are here"
            : returning.kind === "agents"
              ? "Add your agents"
              : "Bring your agents"
        }
        description={
          allHere
            ? "You can add more later."
            : returning.kind === "agents"
              ? "They already work in your other Worktables."
              : "Each app works in one Worktable at a time."
        }
      />
      <div className="mt-7 overflow-hidden rounded-xl card-surface">
        <div className="flex flex-col gap-0.5 p-2">
          {returning.kind === "agents" ? (
            <Groups
              groups={[
                {
                  heading: "Other Worktables",
                  rows: returning.agents
                    .filter((agent) => !agent.here)
                    .map((agent) => (
                      <Row
                        key={agent.key}
                        choosing
                        name={agent.name}
                        family={agent.family}
                        detail={[agent.machine, agent.worktables.join(", ")]
                          .filter(Boolean)
                          .join(" · ")}
                        control={
                          <Checkbox
                            aria-label={`Add ${agent.name}`}
                            checked={!unchosen.has(agent.key)}
                            disabled={add.isPending}
                            onCheckedChange={(checked) =>
                              setUnchosen((current) => {
                                const next = new Set(current)
                                if (checked) next.delete(agent.key)
                                else next.add(agent.key)
                                return next
                              })
                            }
                          />
                        }
                      />
                    )),
                },
                {
                  heading: "Here",
                  rows: returning.agents
                    .filter((agent) => agent.here)
                    .map((agent) => (
                      <Row
                        key={agent.key}
                        name={agent.name}
                        family={agent.family}
                        detail={agent.machine}
                      />
                    )),
                },
              ]}
            />
          ) : (
            <Groups
              groups={[
                {
                  heading: "Other Worktables",
                  rows: returning.apps
                    .filter((app) => !app.worktable?.here)
                    .map((app) => (
                      <Row
                        key={app.clientId}
                        name={app.name}
                        family={app.family}
                        detail={app.worktable?.name}
                        control={
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={move.isPending}
                            onClick={() => move.mutate(app.clientId)}
                          >
                            {move.isPending && move.variables === app.clientId
                              ? "Moving…"
                              : "Move Here"}
                          </Button>
                        }
                      />
                    )),
                },
                {
                  heading: "Here",
                  rows: returning.apps
                    .filter((app) => app.worktable?.here)
                    .map((app) => (
                      <Row
                        key={app.clientId}
                        name={app.name}
                        family={app.family}
                      />
                    )),
                },
              ]}
            />
          )}
        </div>
        {/* Pinned under the agents, as Settings pins Add Agent. */}
        <div className="flex flex-col gap-0.5 px-2 pb-2">
          <div aria-hidden className="mx-2 mb-1.5 border-t border-border/60" />
          <button
            type="button"
            disabled={saving}
            onClick={onConnectAnother}
            className={cn(
              ROW,
              HOVER,
              "disabled:pointer-events-none disabled:opacity-50"
            )}
          >
            <span className="flex size-9 shrink-0 items-center justify-center text-muted-foreground">
              <Plus className="size-4" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              Connect Another Agent
            </span>
          </button>
        </div>
      </div>
      {add.error || move.error ? (
        <Callout variant="danger" className="mt-5">
          {(add.error ?? move.error) instanceof Error
            ? (add.error ?? move.error)!.message
            : "Something went wrong. Try again."}
        </Callout>
      ) : null}
      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        {onBack ? (
          <Button variant="ghost" disabled={saving} onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          {returning.kind === "agents" && !allHere ? (
            <>
              <Button
                variant="ghost"
                disabled={add.isPending}
                onClick={() => {
                  track("connection_skipped")
                  onContinue()
                }}
              >
                Skip for now
              </Button>
              <Button
                disabled={!chosen.length || add.isPending}
                onClick={() => add.mutate(chosen)}
              >
                {add.isPending
                  ? "Adding…"
                  : `Add ${chosen.length === 1 ? "Agent" : `${chosen.length} Agents`}`}
              </Button>
            </>
          ) : (
            <Button disabled={move.isPending} onClick={onContinue}>
              Continue
            </Button>
          )}
        </div>
      </div>
    </>
  )
}
