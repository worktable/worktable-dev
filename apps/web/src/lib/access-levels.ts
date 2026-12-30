import type { AccessLevel, AgentAccess } from "@worktable/types"

export const LEVELS: ReadonlyArray<{
  value: AccessLevel
  label: string
  detail: string
}> = [
  { value: "edit", label: "Edit", detail: "Read, change and reply" },
  {
    value: "read-reply",
    label: "Read and Reply",
    detail: "Read, and answer what’s sent to it",
  },
  { value: "read-only", label: "Read Only", detail: "Read without replying" },
]

/** What an agent's access is called. */
export function accessLabel(access: AgentAccess): string {
  return LEVELS.find((level) => level.value === access)?.label ?? "Custom"
}
