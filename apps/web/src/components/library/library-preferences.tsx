import { useMutation, useQueryClient } from "@tanstack/react-query"
import { SlidersHorizontal } from "lucide-react"
import {
  LIBRARY_SKILL_MODES,
  type LibrarySkillMode,
} from "@worktable/types/setup"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { toast } from "@worktable/ui/components/sonner"
import { saveSetup, usePersonalSetup } from "@/lib/setup"

const options: Record<LibrarySkillMode, { label: string; detail: string }> = {
  relevant: {
    label: "When relevant",
    detail:
      "Use skills that directly match the task. Ask before using a version someone else saved.",
  },
  ask: {
    label: "Ask first",
    detail: "Show me the relevant instructions and ask before using a skill.",
  },
  requested: {
    label: "Only when requested",
    detail: "Keep skills out of suggestions. I’ll ask for the ones I want.",
  },
}

export function LibraryPreferences() {
  const queryClient = useQueryClient()
  const { person, setup } = usePersonalSetup()
  const mode = setup.librarySkillMode ?? "relevant"
  const save = useMutation({
    mutationFn: (librarySkillMode: LibrarySkillMode) =>
      saveSetup(queryClient, { librarySkillMode }),
    onSuccess: () =>
      toast.success(
        "Library preference saved. Reconnect your agents to refresh their instructions."
      ),
    onError: () =>
      toast.error("Couldn’t save your Library preference. Try again."),
  })
  if (!person) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            disabled={save.isPending}
            aria-label={`Library preferences, ${options[mode].label}`}
            className="ml-auto text-muted-foreground"
          />
        }
      >
        <SlidersHorizontal />
        Preferences
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)]"
      >
        <p className="px-2 py-1.5 text-sm font-medium">
          How my agents use skills here
        </p>
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => {
            const next = LIBRARY_SKILL_MODES.find((id) => id === value)
            if (next && next !== mode) save.mutate(next)
          }}
        >
          {LIBRARY_SKILL_MODES.map((id) => (
            <DropdownMenuRadioItem
              key={id}
              value={id}
              closeOnClick
              className="items-start py-2"
            >
              <span className="flex flex-col gap-0.5">
                <span>{options[id].label}</span>
                <span className="text-xs text-muted-foreground">
                  {options[id].detail}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          Your agent’s own rules may still ask it to check the Library. Edit
          those rules separately.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
