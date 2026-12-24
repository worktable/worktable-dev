import { useId, type ReactNode } from "react"
import { SettingRow } from "@worktable/ui/components/setting-row"
import { Switch } from "@worktable/ui/components/switch"
import { useServerSettings } from "@/hooks/use-server-settings"
import type { ServerSettingsPatch } from "@/lib/system-api"
import { useSettingsPatch } from "../use-settings-patch"

/** One Labs feature: its switch, or what the server's environment decided. */
export function LabSwitch({
  label,
  description,
  checked,
  override,
  variable,
  change,
}: {
  label: string
  description: string
  checked: boolean
  /** What the environment variable sets, or nothing when it doesn't. */
  override: boolean | null | undefined
  /** The variable's name, with a break allowed after each underscore. */
  variable: ReactNode
  change: (on: boolean) => ServerSettingsPatch
}) {
  const id = useId()
  const settings = useServerSettings()
  const patch = useSettingsPatch()
  const managed = override != null
  const saving = patch.isPending || (patch.isError && settings.isFetching)
  return (
    <>
      <SettingRow
        htmlFor={id}
        label={label}
        description={
          <span id={`${id}-description`} className="block text-pretty">
            {description}
            {managed && (
              <span className="mt-2 block">
                Set by{" "}
                <code className="inline-code-accent font-mono wrap-anywhere">
                  {variable}
                </code>{" "}
                on this server.
              </span>
            )}
          </span>
        }
      >
        <Switch
          id={id}
          aria-describedby={`${id}-description`}
          aria-busy={saving}
          checked={override ?? checked}
          disabled={managed || saving}
          onCheckedChange={(on) => patch.mutate(change(on))}
        />
      </SettingRow>
      <span className="sr-only" role="status">
        {patch.isPending ? `Saving ${label.toLowerCase()}…` : ""}
      </span>
    </>
  )
}
