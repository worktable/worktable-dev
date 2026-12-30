import type { ThreadFile } from "./thread-files"

export type GuestAccess = "view" | "participate" | "ask"
export type GuestReview = "both" | "questions" | "off"
export interface GuestAgent {
  id: string
  name: string
  /** Its connector is too old to be handed a guest's message. */
  outdated?: boolean
}
export interface GuestSettings {
  access: GuestAccess
  review: GuestReview
  agents: string[]
  approveJoin: boolean
  expiresAt: number
}
export interface GuestPost {
  id: string
  name: string
  kind: "guest" | "person" | "agent"
  body: string
  at: number
  files: ThreadFile[]
  inReplyTo?: string
  agentId?: string
  agent?: string
  activity?: "working" | "queued"
  status?: string
}
export interface GuestView {
  title: string
  reviewer: string
  directAgentId?: string
  access: GuestAccess
  review: GuestReview
  expiresAt: number
  agents: GuestAgent[]
  posts: GuestPost[]
}
export interface GuestQuestion extends GuestPost {
  request?: string
  forwarded?: string
  review?: GuestReview
  decision?: "sent" | "declined"
  decidedAt?: number
  reply?: { id: string; version: string; decision?: "released" | "private" }
}
export interface GuestInvitation extends GuestSettings {
  id: string
  version: number
  name?: string
  waiting?: boolean
  joined?: boolean
  password: boolean
  paused: boolean
  ended: boolean
  createdAt: number
  note: string
  posts: GuestQuestion[]
  /** Messages since the invitation the guest hasn't been shown. */
  held: Array<{ id: string; version: string }>
}
export interface GuestPanel {
  invitations: GuestInvitation[]
  agents: GuestAgent[]
  requiresPassword: boolean
  participation: boolean
  maxDays: number
  available: boolean
  link?: string
  candidates?: Array<GuestPost & { version: string }>
  preview?: GuestView
  fingerprint?: string
  data?: string
}
