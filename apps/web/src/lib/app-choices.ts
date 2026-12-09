import { useQuery } from "@tanstack/react-query"
import type { AgentConnection } from "@worktable/types"
import { fetchJSON, HttpError } from "./http"

/** An app at Cloud's shared address, from the family Cloud recognizes. */
export type AppFamily = "chatgpt" | "claude" | "grok"

/**
 * One app the person connected through Cloud. Cloud still sends each app to
 * one Worktable, so whether that is this one decides which setup steps work
 * here and whether auto-reply can start here.
 */
export interface AppChoice {
  clientId: string
  name: string
  family: AppFamily | null
  /** Null until the person has a Worktable it can work in. */
  worktable: {
    /** Whether it is the Worktable open here. */
    here: boolean
  } | null
}

export interface AppChoices {
  apps: AppChoice[]
  /** Cloud's Apps page, which lists every app and moves one anywhere. */
  appsUrl: string
  /**
   * Cloud's Agents page, where the person manages every agent across their
   * Worktables. Only for someone Cloud has given it to.
   */
  agentsUrl?: string
}

/**
 * Where the person's Cloud apps work, from Cloud. Null when this Worktable
 * isn't reached through Cloud, or Cloud can't say: the setup steps then read
 * as they did before Cloud told us.
 */
export function useAppChoices(active = true) {
  return useQuery({
    queryKey: ["app-choices"],
    queryFn: async (): Promise<AppChoices | null> => {
      try {
        return await fetchJSON<AppChoices>("/api/app-choices")
      } catch (error) {
        if (error instanceof HttpError && [400, 404, 503].includes(error.status))
          return null
        throw error
      }
    },
    enabled: active,
    retry: false,
    // Apps move on Cloud's own pages too, so coming back to Settings reads
    // again; the app turns refetching on focus off everywhere else.
    refetchOnWindowFocus: true,
  })
}

/** The app of this family that works through Cloud, if the person has one. */
export function appOfFamily(
  choices: AppChoices | null | undefined,
  family: AppFamily
): AppChoice | undefined {
  return choices?.apps.find((app) => app.family === family)
}

/** The app behind a connection, matched by its signed client id. */
function appForClient(
  choices: AppChoices | null | undefined,
  clientId: string | null | undefined
): AppChoice | undefined {
  if (!clientId) return undefined
  return choices?.apps.find((app) => app.clientId === clientId)
}

/** The Cloud app behind a connection, when Cloud says where it works. */
export function useConnectionApp(
  connection: AgentConnection | null | undefined,
  active = true
): AppChoice | undefined {
  const choices = useAppChoices(active && connection?.authKind === "oauth")
  return connection?.target.kind === "mcp-client"
    ? appForClient(choices.data, connection.target.clientId)
    : undefined
}

/** Whether an app works in a Worktable other than this one. */
export function worksElsewhere(app: AppChoice | undefined): boolean {
  return Boolean(app?.worktable && !app.worktable.here)
}
