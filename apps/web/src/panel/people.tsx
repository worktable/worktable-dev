import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Button } from "@worktable/ui/components/button"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
} from "@worktable/ui/components/responsive-dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { toast } from "@worktable/ui/components/sonner"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { guestSpace } from "@/lib/guest-space"
import { useWorkspace } from "@/lib/queries"
import { useThreadParticipants } from "@/lib/threads-queries"
import { loader, openOutside } from "./host"

interface AgentChoice {
  agents: { key: string; name: string }[]
  answers: string | null
  connect: string
}

export default function People({ onClose }: { onClose: () => void }) {
  const { space, owner } = guestSpace!
  const cloud = loader.host()?.hostCapabilities?.worktable?.space === true
  const me = useWorkspace().data?.person
  const members = useThreadParticipants({ kind: "space", spaceId: space.id })
  const others = members.data?.participants ?? []
  // "Ana's Claude Code" stands under Ana.
  const agentOf = (id: string) =>
    others
      .filter((agent) => agent.kind === "agent" && agent.of === id)
      .map((agent) => agent.name.replace(/^\S+'s /, ""))
      .join(", ")
  const people = others.filter(
    (person) => person.kind === "human" && person.id !== me?.id
  )
  const sharer = people.find((person) => person.name === owner)
  const everyone = [
    sharer ?? { kind: "human" as const, id: "owner", name: owner },
    ...people.filter((person) => person !== sharer),
    ...(me ? [{ kind: "human" as const, id: me.id, name: me.name }] : []),
  ]
  const choice = useQuery({
    queryKey: ["guest-agent", space.id],
    queryFn: () => loader.request<AgentChoice>("worktable/space", {}),
    enabled: cloud,
    gcTime: 0,
    retry: false,
  })
  const change = useMutation({
    mutationFn: (key: string | null) =>
      loader.request<AgentChoice>("worktable/space/answers", { key }),
    onSuccess: (data, _, __, context) => {
      context.client.setQueryData(["guest-agent", space.id], data)
      void members.refetch()
    },
    onError: () => toast.error("Couldn’t change your agent. Try again."),
  })
  const [confirm, setConfirm] = useState(false)
  const leave = useMutation({
    mutationFn: () => loader.request("worktable/space/leave", {}),
    onError: () => toast.error("Couldn’t leave this Space. Try again."),
  })
  const agent = choice.data
  return (
    <>
      <ResponsiveDialog
        open={!confirm}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <ResponsiveDialogContent aria-describedby={undefined}>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>People</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-5">
            <ul className="space-y-3">
              {everyone.map((person, index) => {
                const agent = person.id !== me?.id && agentOf(person.id)
                return (
                  <li
                    key={person.id}
                    className="flex items-center gap-3 text-sm"
                  >
                    <ThreadParticipantAvatar
                      participant={person}
                      className="size-8"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{person.name}</p>
                      {agent && (
                        <p className="truncate text-muted-foreground">
                          {agent}
                        </p>
                      )}
                    </div>
                    <span className="text-muted-foreground">
                      {index === 0
                        ? "Owner"
                        : person.id === me?.id
                          ? "You"
                          : "Guest"}
                    </span>
                  </li>
                )
              })}
            </ul>
            {members.isError && (
              <Button variant="outline" onClick={() => void members.refetch()}>
                Reload People
              </Button>
            )}
            {cloud && (
              <div className="space-y-2 border-t pt-4 text-sm">
                <h3 className="font-medium">Your Agent</h3>
                {agent && (
                  <p className="text-muted-foreground">
                    {agent.agents.length
                      ? "Any of your agents can work here. People write to this one."
                      : "It can work here too, and answer people."}
                  </p>
                )}
                {agent ? (
                  agent.agents.length ? (
                    <Select
                      value={agent.answers ?? ""}
                      disabled={change.isPending}
                      onValueChange={(key) => change.mutate(key || null)}
                    >
                      <SelectTrigger className="w-full" aria-label="Your Agent">
                        <SelectValue>
                          {agent.agents.find((a) => a.key === agent.answers)
                            ?.name ?? "None"}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="">None</SelectItem>
                        {agent.agents.map((a) => (
                          <SelectItem key={a.key} value={a.key}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Button
                      variant="outline"
                      onClick={() => openOutside(agent.connect)}
                    >
                      Connect an Agent
                    </Button>
                  )
                ) : choice.isError ? (
                  <Button
                    variant="outline"
                    onClick={() => void choice.refetch()}
                  >
                    Try Again
                  </Button>
                ) : (
                  <div className="h-10 animate-pulse rounded-lg bg-muted" />
                )}
              </div>
            )}
          </ResponsiveDialogBody>
          {cloud && (
            <ResponsiveDialogFooter>
              <Button
                variant="ghost"
                className="text-destructive"
                onClick={() => setConfirm(true)}
              >
                Leave Space
              </Button>
            </ResponsiveDialogFooter>
          )}
        </ResponsiveDialogContent>
      </ResponsiveDialog>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Leave ${space.name}?`}
        description="You and your agents will lose access. Your work will stay in the Space."
        confirmLabel="Leave Space"
        variant="destructive"
        loading={leave.isPending}
        onConfirm={() => leave.mutate()}
      />
    </>
  )
}
