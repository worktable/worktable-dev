import { Copy, Eye, EyeOff, RefreshCw } from "lucide-react"
import { useId, useState, useRef, useEffect } from "react"
import { Button } from "@worktable/ui/components/button"
import { Input } from "@worktable/ui/components/input"
import { Switch } from "@worktable/ui/components/switch"
import { SettingRow } from "@worktable/ui/components/setting-row"
import { toast } from "@worktable/ui/components/sonner"

async function generate() {
  const { words } = await import("./passphrase-words")
  // Reject the incomplete interval so every word has the same probability.
  const ceiling = 65536 - (65536 % words.length)
  const phrase = []
  while (phrase.length < 6) {
    const [index] = crypto.getRandomValues(new Uint16Array(1))
    if (index! < ceiling) phrase.push(words[index! % words.length])
  }
  return phrase.join("-")
}

/** A password switch and, while it's on, the field for a new password. */
export function PasswordFields({
  enabled,
  required,
  hasPassword,
  value,
  disabled,
  onEnabledChange,
  onValueChange,
  inputRef,
  icon,
}: {
  enabled: boolean
  /** The owner policy needs a password on every link. */
  required: boolean
  /** The link already has one; a blank field keeps it. */
  hasPassword: boolean
  value: string
  disabled: boolean
  onEnabledChange: (enabled: boolean) => void
  onValueChange: (value: string) => void
  icon?: React.ReactNode
  inputRef?: React.Ref<HTMLInputElement>
}) {
  const id = useId()
  const [shown, setShown] = useState(false)
  const update = useRef(onValueChange)
  useEffect(() => {
    update.current = onValueChange
  })
  const initialized = useRef(false)
  useEffect(() => {
    if (!enabled) {
      initialized.current = false
      return
    }
    if (hasPassword || value || initialized.current) return
    let active = true
    void generate()
      .then((password) => {
        if (active && !initialized.current) {
          initialized.current = true
          update.current(password)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [enabled, hasPassword, value])
  return (
    <div className="space-y-2">
      <SettingRow
        label={
          <span className="flex items-center gap-2">
            {icon}Ask for a password
          </span>
        }
        htmlFor={`${id}-enabled`}
      >
        <Switch
          id={`${id}-enabled`}
          checked={enabled}
          disabled={disabled || required}
          onCheckedChange={(next) => {
            setShown(false)
            onEnabledChange(next)
          }}
        />
      </SettingRow>
      {enabled ? (
        <>
          <label htmlFor={`${id}-password`} className="sr-only">
            {hasPassword ? "New password" : "Link password"}
          </label>
          <div className="relative">
            <Input
              className="pr-28"
              ref={inputRef}
              id={`${id}-password`}
              type={shown ? "text" : "password"}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required={!hasPassword}
              disabled={disabled}
              placeholder={
                hasPassword
                  ? "Leave blank to keep the password"
                  : "At least 8 characters"
              }
              value={value}
              // Don't insert a suggestion after someone starts entering their
              // own password while the word list is still loading.
              onFocus={() => {
                initialized.current = true
              }}
              onChange={(event) => {
                initialized.current = true
                onValueChange(event.target.value)
              }}
            />
            <div className="absolute inset-y-0 right-1 flex items-center gap-0.5 text-muted-foreground">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={shown ? "Hide" : "Reveal"}
                title={shown ? "Hide" : "Reveal"}
                disabled={!value || disabled}
                onClick={() => setShown(!shown)}
              >
                {shown ? <EyeOff /> : <Eye />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Copy password"
                title="Copy password"
                disabled={!value || disabled}
                onClick={() =>
                  void navigator.clipboard.writeText(value).then(
                    () => toast.success("Password copied"),
                    () => toast.error("Couldn’t copy password")
                  )
                }
              >
                <Copy />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={value ? "Regenerate" : "Generate"}
                title={value ? "Regenerate" : "Generate"}
                disabled={disabled}
                onClick={() =>
                  void generate()
                    .then(onValueChange)
                    .catch(() => toast.error("Enter your own password."))
                }
              >
                <RefreshCw />
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Send the password separately from the link.
          </p>
          {hasPassword && value ? (
            <p className="text-xs text-muted-foreground">
              Changing it asks visitors to unlock the link again.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
