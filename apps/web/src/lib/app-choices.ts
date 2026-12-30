import { useQuery } from "@tanstack/react-query"
import { platformForName, type AgentConnection } from "@worktable/types"
import { fetchJSON, HttpError } from "./http"

/** An app at Cloud's shared address, from the family Cloud recognizes. */
export type AppFamily = "chatgpt" | "claude" | "grok" | "muse"

/**
 * One app the person connected through Cloud. Cloud still sends each app to
 * one Worktable, so whether that is this one decides which setup steps work
 * here and whether auto-reply can start here.
 */
export interface AppChoice {
  clientId: string
  name: string
  /** Null for an app Cloud doesn't name a family for, such as Muse. */
  family: AppFamily | null
  /** Null until the person has a Worktable it can work in. */
  worktable: {
    name: string
    /** Whether it is the Worktable open here. */
    here: boolean
  } | null
}

/**
 * One of the person's agents, for a new Worktable's setup, from a Cloud
 * where agents work in several Worktables.
 */
export interface SetupAgent {
  key: string
  name: string
  family: AppFamily | null
  /** The computer a coding agent runs on. */
  machine?: string
  /** The other Worktables it works in, by name. */
  worktables: string[]
  here: boolean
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
  /** Asked for by setup, from a Cloud with the agent router. */
  agents?: SetupAgent[]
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
  return choices?.apps.find(
    (app) =>
      app.family === family ||
      // An older Worktable refuses a list naming a family it doesn't know, so
      // Cloud leaves Muse's out.
      (family === "muse" && !app.family && platformForName(app.name) === "muse")
  )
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

export const SETUP_CHOICES = ["app-choices", "setup"] as const
const SETUP_CHOICES_URL = "/api/app-choices?agents=1"

/**
 * Where the person's agents and apps already work, for a new Worktable's
 * setup: null off Cloud, or when Cloud can't say.
 */
export function useSetupChoices(active: boolean) {
  return useQuery({
    queryKey: SETUP_CHOICES,
    queryFn: async (): Promise<AppChoices | null> => {
      try {
        return await fetchJSON<AppChoices>(SETUP_CHOICES_URL)
      } catch (error) {
        if (
          error instanceof HttpError &&
          [400, 404, 503].includes(error.status)
        )
          return null
        throw error
      }
    },
    enabled: active,
    retry: false,
  })
}

/** Adds some of the person's agents to this Worktable, at Edit. */
export function addAgentsHere(keys: string[]): Promise<AppChoices> {
  return fetchJSON<AppChoices>(SETUP_CHOICES_URL, {
    method: "POST",
    body: JSON.stringify({ add: keys }),
  })
}

/** Moves an app to this Worktable, out of the one it worked in. */
export function moveAppHere(clientId: string): Promise<AppChoices> {
  return fetchJSON<AppChoices>(SETUP_CHOICES_URL, {
    method: "POST",
    body: JSON.stringify({ clientId }),
  })
}

/**
 * The agents a person already has elsewhere, when they set up another
 * Worktable: with the agent router they join several Worktables, so they
 * are added here; otherwise each app works in one, and moves here.
 */
export type Returning =
  { kind: "agents"; agents: SetupAgent[] } | { kind: "apps"; apps: AppChoice[] }

/** Null for someone with no agents yet, who gets the first-time steps. */
export function returningFrom(
  choices: AppChoices | null | undefined
): Returning | null {
  if (!choices) return null
  if (choices.agents)
    return choices.agents.length
      ? { kind: "agents", agents: choices.agents }
      : null
  const apps = choices.apps.filter((app) => app.worktable)
  return apps.length ? { kind: "apps", apps } : null
}
