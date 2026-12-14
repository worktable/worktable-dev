import { createContext } from "react"
import type { SetupSource } from "@worktable/types/analytics"

// The app shell can cover the picker without loading the setup screens.
export const SetupOrigin = createContext<SetupSource | null>("checklist")
