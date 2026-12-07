import type { FormEvent } from "react"
import { Badge } from "@worktable/ui/components/badge"
import { Button } from "@worktable/ui/components/button"
import { Callout } from "@worktable/ui/components/callout"
import { Checkbox } from "@worktable/ui/components/checkbox"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@worktable/ui/components/field"
import { Input } from "@worktable/ui/components/input"
import { BackButton, DisplayTitle, InlineMessage } from "../components"
import {
  ADDRESS_INPUT_ID,
  checkRemoteOrigin,
  type RemoteDraft,
} from "../drafts"
import { Page } from "../frame"
import type { SavedConnection } from "../native"

export function RemoteScreen({
  savedConnections,
  draft,
  busy,
  direction,
  onDraftChange,
  onBack,
  onConnect,
  onOpenSaved,
  onFinishSaved,
  onForgetSaved,
}: {
  savedConnections: SavedConnection[]
  draft: RemoteDraft
  busy: boolean
  direction: "forward" | "back" | "replace"
  onDraftChange: (draft: RemoteDraft) => void
  onBack: () => void
  onConnect: (origin: string, insecure: boolean) => void
  onOpenSaved: (connection: SavedConnection) => void
  onFinishSaved: (connection: SavedConnection) => void
  onForgetSaved: (connection: SavedConnection) => void
}) {
  const check = checkRemoteOrigin(draft.address)
  const typed = draft.address.trim().length > 0
  const insecure = Boolean(check.insecure)
  const message = draft.error || (typed && check.message) || ""
  const canConnect =
    !busy && Boolean(check.origin) && (!insecure || draft.confirmedInsecure)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!check.origin || !canConnect) {
      document.getElementById(ADDRESS_INPUT_ID)?.focus()
      return
    }
    onConnect(check.origin, insecure)
  }

  return (
    <Page
      layout="choice"
      direction={direction}
      labelledBy="remote-title"
      className="max-w-[820px]"
    >
      <div className="mb-9.5 flex max-w-[660px] flex-col">
        <BackButton onClick={onBack} disabled={busy} />
        <DisplayTitle id="remote-title">Connect to Worktable</DisplayTitle>
      </div>

      {savedConnections.length > 0 ? (
        <section aria-labelledby="saved-connections-title" className="mb-9.5">
          <p
            id="saved-connections-title"
            className="mb-3 text-[11px] font-semibold tracking-[0.16em] text-primary-text uppercase"
          >
            Saved servers
          </p>
          <div className="grid gap-2.5">
            {savedConnections.map((connection) => (
              <article
                key={connection.id}
                className="flex items-center justify-between gap-5 rounded-xl card-surface px-4 py-3.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <strong className="truncate text-[15px] font-semibold">
                      {connection.displayName}
                    </strong>
                    {connection.origin.startsWith("http://") ? (
                      <Badge className="bg-warning/15 text-foreground">
                        Unencrypted
                      </Badge>
                    ) : null}
                  </div>
                  <code
                    title={connection.origin}
                    className="mt-1 block truncate font-mono text-[11px] text-muted-foreground"
                  >
                    {connection.origin}
                  </code>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      connection.verified
                        ? onOpenSaved(connection)
                        : onFinishSaved(connection)
                    }
                  >
                    {connection.verified ? "Open" : "Finish setup"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
                    disabled={busy}
                    onClick={() => onForgetSaved(connection)}
                  >
                    Forget
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      <form
        onSubmit={submit}
        noValidate
        className="rounded-2xl card-surface p-6"
      >
        <Field>
          <FieldLabel
            htmlFor={ADDRESS_INPUT_ID}
            className="text-[15px] font-semibold text-reading-foreground"
          >
            Worktable address
          </FieldLabel>
          <FieldDescription className="mb-3.5 text-[13px]">
            Enter the address you use to open Worktable.
          </FieldDescription>
          <Input
            id={ADDRESS_INPUT_ID}
            name="origin"
            type="url"
            inputMode="url"
            autoComplete="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="https://worktable.example.com"
            required
            aria-invalid={message ? true : undefined}
            value={draft.address}
            onChange={(event) =>
              onDraftChange({
                ...draft,
                address: event.target.value,
                error: "",
                confirmedInsecure: checkRemoteOrigin(event.target.value)
                  .insecure
                  ? draft.confirmedInsecure
                  : false,
              })
            }
            className="h-11.5 font-mono text-[13px] md:text-[13px]"
          />
        </Field>
        <InlineMessage
          className="mt-2"
          message={message}
          tone={message ? "error" : "neutral"}
        />
        {insecure ? (
          <div role="alert" className="mt-4.5">
            <Callout variant="warning" title="This address isn’t secure">
              <p className="mb-3 text-xs">
                Only continue on a network you trust.
              </p>
              <label className="flex cursor-pointer items-start gap-2.5 text-xs font-semibold">
                <Checkbox
                  className="mt-px"
                  checked={draft.confirmedInsecure}
                  onCheckedChange={(checked) =>
                    onDraftChange({ ...draft, confirmedInsecure: checked })
                  }
                />
                Continue with this address.
              </label>
            </Callout>
          </div>
        ) : null}
        <div className="flex justify-end pt-5.5">
          <Button type="submit" disabled={!canConnect}>
            Connect
          </Button>
        </div>
      </form>
    </Page>
  )
}
