import type { ReactNode } from "react"

declare const require: (path: string) => unknown
// The package's own entry would load every icon there is.
const { LucideProvider } =
  require("../node_modules/lucide-react-native/dist/esm/context.mjs") as Pick<
    typeof import("lucide-react-native"),
    "LucideProvider"
  >

/** Around the app: every icon has lines of this one weight. A check is bolder. */
export const IconWeight = ({ children }: { children: ReactNode }) => (
  <LucideProvider strokeWidth={1.75}>{children}</LucideProvider>
)
