import type { ComponentType } from "react"
import { Cloud, Laptop, Server } from "lucide-react"
import { BrandMark, DisplayTitle } from "../components"
import { Page } from "../frame"
import type { Provider } from "../native"

const choices: Array<{
  provider: Provider
  title: string
  description: string
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>
}> = [
  {
    provider: "local",
    title: "On this Mac",
    description: "Keep your files on this Mac.",
    Icon: Laptop,
  },
  {
    provider: "selfHosted",
    title: "Self-hosted",
    description: "Connect to a server you run.",
    Icon: Server,
  },
  {
    provider: "cloud",
    title: "Worktable Cloud",
    description: "Sign in to your hosted Worktable.",
    Icon: Cloud,
  },
]

export function ProvidersScreen({
  direction,
  busy,
  onChoose,
}: {
  direction: "forward" | "back" | "replace"
  busy: boolean
  onChoose: (provider: Provider) => void
}) {
  return (
    <Page layout="choice" direction={direction} labelledBy="provider-title">
      <div className="mb-8.5 flex flex-col items-center self-center text-center">
        <BrandMark className="mb-5.5" />
        <DisplayTitle id="provider-title">Get started</DisplayTitle>
      </div>
      <div className="grid grid-cols-3 gap-3.5 max-[820px]:grid-cols-1">
        {choices.map(({ provider, title, description, Icon }) => (
          <button
            key={provider}
            type="button"
            disabled={busy}
            onClick={() => onChoose(provider)}
            className="flex min-h-[190px] flex-col items-start rounded-2xl card-surface-interactive card-surface p-6 text-left transition-[border-color,transform] duration-150 outline-none hover:-translate-y-0.5 focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-0 disabled:opacity-60"
          >
            <span className="mb-7 grid size-10 place-items-center rounded-lg bg-surface-tint text-primary-text">
              <Icon aria-hidden className="size-5" />
            </span>
            <strong className="text-base font-semibold">{title}</strong>
            <span className="mt-1.5 text-sm text-muted-foreground">
              {description}
            </span>
          </button>
        ))}
      </div>
    </Page>
  )
}
