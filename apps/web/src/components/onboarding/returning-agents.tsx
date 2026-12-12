import { useState, type ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Check } from "lucide-react"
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
import { StepHeading } from "./onboarding-shared"

/** The logo for an app Cloud knows only by its family, such as Grok. */
const FAMILY_PLATFORM: Record<AppFamily, AgentPlatformId> = {
  chatgpt: "chatgpt",
  claude: "claude",
  grok: "grok-bot",
}

function Row({
  name,
  family,
  detail,
  control,
}: {
  name: string
  family: AppFamily | null
  detail?: string
  control: ReactNode
}) {
  const named = platformForName(name)
  const platform = named === "other" && family ? FAMILY_PLATFORM[family] : named
  return (
    <li className="flex min-h-16 items-center gap-3 px-4 py-3">
      <AgentAvatar name={name} platform={platform} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{name}</p>
        {detail ? (
          <p className="truncate text-xs text-muted-foreground">{detail}</p>
        ) : null}
      </div>
      {control}
    </li>
  )
}

function Here() {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
      <Check className="size-4 text-primary" aria-hidden />
      Here
    </span>
  )
}

export function ReturningAgentsStep({
  returning,
  onConnectAnother,
  onContinue,
  onBack,
}: {
  returning: Returning
  onConnectAnother: () => void
  onContinue: () => void
  onBack?: () => void
}) {
  const queryClient = useQueryClient()
  const keep = (choices: AppChoices) =>
    queryClient.setQueryData(SETUP_CHOICES, choices)
  // Every agent not here yet starts chosen.
  const [unchosen, setUnchosen] = useState<Set<string>>(() => new Set())
  const add = useMutation({
    mutationFn: addAgentsHere,
    onSuccess: (choices) => {
      keep(choices)
      onContinue()
    },
  })
  const move = useMutation({ mutationFn: moveAppHere, onSuccess: keep })
  // Leaving mid-save would let the save move setup on from elsewhere.
  const saving = add.isPending || move.isPending

  const items = returning.kind === "agents" ? returning.agents : returning.apps
  const allHere = items.every((item) =>
    "key" in item ? item.here : item.worktable?.here
  )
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
      <ul className="mt-7 divide-y divide-border overflow-hidden rounded-xl card-surface">
        {returning.kind === "agents"
          ? returning.agents.map((agent) => (
              <Row
                key={agent.key}
                name={agent.name}
                family={agent.family}
                detail={[
                  agent.machine ? `On ${agent.machine}` : null,
                  agent.here ? null : agent.worktables.join(", ") || null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                control={
                  agent.here ? (
                    <Here />
                  ) : (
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
                  )
                }
              />
            ))
          : returning.apps.map((app) => (
              <Row
                key={app.clientId}
                name={app.name}
                family={app.family}
                detail={
                  app.worktable && !app.worktable.here
                    ? `Works in ${app.worktable.name}`
                    : undefined
                }
                control={
                  app.worktable?.here ? (
                    <Here />
                  ) : (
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
                  )
                }
              />
            ))}
      </ul>
      <Button
        variant="link"
        className="mt-3 h-auto px-0"
        disabled={saving}
        onClick={onConnectAnother}
      >
        Connect Another Agent
      </Button>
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
                onClick={onContinue}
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
