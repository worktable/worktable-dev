import type { LucideIcon } from "lucide-react-native"
import { Choice, Sheet } from "./Sheet"

/** Something that can be done with a thing, wherever that thing is shown. */
export type Act = {
  icon: LucideIcon
  label: string
  /** A few words about it, such as when a Doc archives. */
  detail?: string
  danger?: boolean
  disabled?: boolean
  /** It leads on inside the Sheet, which stays open for it. */
  leads?: boolean
  run: () => void
}

/** The ones there are, in order. */
export const acts = (...list: (Act | false | undefined)[]) =>
  list.filter((act): act is Act => !!act)

export function Actions({ of, close }: { of: Act[]; close: () => void }) {
  return of.map(({ leads, run, ...act }) => (
    <Choice
      key={act.label}
      {...act}
      onPress={() => {
        if (!leads) close()
        run()
      }}
    />
  ))
}

/** What can be done with something that was held. */
export function ActionSheet({
  title,
  sub,
  of,
  close,
}: {
  title: string
  sub?: string
  of: Act[]
  close: () => void
}) {
  return (
    <Sheet title={title} sub={sub} close={close}>
      <Actions of={of} close={close} />
    </Sheet>
  )
}
