import { Button } from "@worktable/ui/components/button"
import { BackButton, BrandMark, DisplayTitle } from "../components"
import { Page } from "../frame"

export function CloudScreen({
  message,
  signedInBefore,
  canRemove,
  busy,
  direction,
  onBack,
  onSignIn,
  onRemove,
}: {
  message: string
  signedInBefore: boolean
  canRemove: boolean
  busy: boolean
  direction: "forward" | "back" | "replace"
  onBack: () => void
  onSignIn: () => void
  onRemove: () => void
}) {
  return (
    <Page
      layout="choice"
      direction={direction}
      labelledBy="cloud-title"
      className="items-center text-center"
    >
      <div className="mb-8.5 flex w-[min(100%,660px)] flex-col items-center">
        <BackButton onClick={onBack} disabled={busy} />
        <BrandMark className="mb-5.5" />
        <DisplayTitle
          id="cloud-title"
          className="max-w-[620px] text-[clamp(36px,4.6vw,52px)] leading-[1.06]"
        >
          Sign in
        </DisplayTitle>
        <p className="mt-4.5 max-w-[580px] text-base leading-[1.65] text-reading-foreground">
          {message}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2.5">
        {canRemove ? (
          <Button
            variant="ghost"
            className="text-muted-foreground"
            onClick={onRemove}
            disabled={busy}
          >
            Remove connection
          </Button>
        ) : null}
        <Button onClick={onSignIn} disabled={busy}>
          {signedInBefore ? "Sign in again" : "Sign in"}
        </Button>
      </div>
    </Page>
  )
}
