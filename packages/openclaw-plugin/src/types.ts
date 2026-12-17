export interface WorktableParticipant {
  id: string
  kind: "human" | "agent" | "system"
  name: string
}

/** Which Worktable something is in, as agent previews name it. */
export interface WorktableLabel {
  handle: string
  name: string
}

/** An MCP tool as a Worktable lists it. */
export interface ToolDefinition {
  name: string
  inputSchema: object
  annotations?: { readOnlyHint?: boolean; [key: string]: unknown }
  [key: string]: unknown
}

/** An MCP tool result as a Worktable returns it. */
export interface ToolCallResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
  [key: string]: unknown
}

export interface WorktableMessage {
  guestDelivery?: { guestId: string; name: string; reviewer: string | null }
  id: string
  sequence: number
  authorIdentityId?: string
  authorMemberId?: string
  notifyIdentityIds?: string[]
  responseRequest?: {
    identityId: string
    status: "open" | "responded" | "withdrawn"
    respondedBy?: string
  }
  authorId?: string
  recipientIds?: string[]
  body: string
  inReplyTo?: string
  idempotencyKey: string
  createdAt: string
}

export type WorktableThreadLocation =
  | { kind: "worktable" }
  | { kind: "space"; spaceId: string }

export interface WorktableThread {
  id: string
  version: 3
  location: WorktableThreadLocation
  /** Deprecated V1 migration provenance used for durable session keys. */
  spaceId?: string
  title: string
  members: WorktableParticipant[]
  identities: Array<{
    id: string
    memberId: string
    name: string
    default: boolean
    status: "active" | "inactive"
  }>
}

/**
 * The comments waiting for this agent on one page, handed out together under
 * one lease. One turn answers them; its answer is posted on each one.
 */
export interface ClaimedWorktableComments {
  kind: "comments"
  messageId: string
  threadId: string
  location: WorktableThreadLocation
  leaseId: string
  leaseExpiresAt: string
  identityId: string
  /** id: the page's durable id, which a rename doesn't change. */
  page: { spaceId: string; path: string; title: string; id?: string }
  /** The same on every retry of this batch. */
  batchId?: string
  comments: Array<{
    annotationId: string
    requestId: string
    quote?: string
    body: string
    /** For an agent, who connected it, so each author is judged on its own. */
    from: WorktableParticipant & { connectedBy?: string | null }
    replies: Array<{ from: string; body: string }>
  }>
  connectedBy?: ClaimedWorktableDelivery["connectedBy"]
  /** The Worktable it came from, where Worktable names it (agent previews). */
  worktable?: WorktableLabel
  /** An earlier lease took this page and stopped before it finished. */
  interrupted?: boolean
}

export interface ClaimedWorktableDelivery {
  kind?: undefined
  messageId: string
  threadId: string
  location: WorktableThreadLocation
  leaseId: string
  leaseExpiresAt: string
  identityId: string
  thread: WorktableThread
  message: WorktableMessage
  /**
   * Whether this Worktable has one person, or else who connected this agent
   * and who connected the author when that is an agent, each as a thread
   * member id; null where nobody is on record. Absent from a Worktable too
   * old to say.
   */
  connectedBy?: {
    onePerson?: boolean
    recipient?: string | null
    author?: string | null
  }
  /** The Worktable it came from, where Worktable names it (agent previews). */
  worktable?: WorktableLabel
  /**
   * Whether someone named the thread, rather than its first message.
   * Absent from a Worktable too old to take a title on a reply.
   */
  titleChosen?: boolean
  /**
   * The thread's turn: what is new for this agent there, oldest first, and
   * which of it asks for an answer. Only from a Worktable that hands out
   * turns, to a claim that asked for them.
   */
  turn?: WorktableTurn
  /** An earlier lease took this turn and stopped before it finished. */
  interrupted?: boolean
}

export interface WorktableTurn {
  /** The same on every retry of this turn. */
  id: string
  messages: WorktableMessage[]
  /** The messages that ask this agent to answer. */
  asks: string[]
  /**
   * A person's replies to this agent's own messages: each gets a response,
   * even one saying what it can't do from here.
   */
  personReplies?: string[]
  /** Who connected each agent that wrote in the turn, by member id. */
  connectedBy?: Record<string, string | null>
}

export interface WorktablePostResult {
  threadId: string
  location?: WorktableThreadLocation
  spaceId?: string
  messageId: string
  cursor: number
}

export interface WorktableThreadSummary {
  id: string
  version?: 1 | 2 | 3
  location?: WorktableThreadLocation
  spaceId?: string
  title: string
  participants?: WorktableParticipant[]
  members?: WorktableParticipant[]
  identities?: Array<{ id: string; memberId: string; name: string }>
}

export interface ThreadProgress {
  state: string
  receivedCharacters?: number
}

export interface AgentDispatchInput {
  accountId: string
  location?: WorktableThreadLocation
  conversationId?: string
  threadTarget?: string
  /** Deprecated compatibility input for qualified V1 Space sessions. */
  spaceId?: string
  threadId: string
  messageId: string
  body: string
  /**
   * What the agent reads, when it differs from the message itself: a turn of
   * several messages, or one with a note. Commands are still read from body.
   */
  agentBody?: string
  sender: WorktableParticipant
  /** The Worktable the message came from, where Worktable names it. */
  worktable?: WorktableLabel
  /** Ask the agent for a topic line: nobody has named the thread yet. */
  nameThread?: boolean
  /**
   * Whether OpenClaw may read commands in this message. Only the person who
   * connected this OpenClaw gets them; anyone else is plain text to the agent.
   */
  commandAuthorized: boolean
}

export interface AgentDispatchCallbacks {
  onWorking(): Promise<void>
  onReceiving(receivedCharacters: number): Promise<void>
}

export interface AgentDispatcher {
  /**
   * Resolves with the visible reply, or "" when a completed turn produced none.
   * Rejects when the turn was interrupted or did not run.
   */
  dispatch(
    input: AgentDispatchInput,
    callbacks: AgentDispatchCallbacks,
    signal?: AbortSignal
  ): Promise<string>
}

export interface WorktableClient {
  close(): Promise<void>
  participants(signal?: AbortSignal): Promise<WorktableParticipant[]>
  listThreads(spaceId?: string): Promise<WorktableThreadSummary[]>
  claim(
    waitSeconds?: number,
    signal?: AbortSignal
  ): Promise<ClaimedWorktableDelivery | ClaimedWorktableComments | null>
  /**
   * Reply on comments outside a lease, as when OpenClaw finishes a turn it
   * recovered after a restart: each message it sends goes on the comments
   * the turn was about, as it would go into a thread. Returns those replied on.
   */
  answerComments(input: {
    spaceId: string
    annotationIds: string[]
    body: string
    /** OpenClaw's id for this send, the same when it sends it again. */
    deliveryId?: string
  }): Promise<string[]>
  /** Answer a page of comments under its lease. */
  replyToComments(input: {
    messageId: string
    leaseId: string
    body: string
  }): Promise<void>
  accept(messageId: string, leaseId: string): Promise<void>
  progress(
    messageId: string,
    leaseId: string,
    phase: "working" | "receiving",
    receivedCharacters?: number
  ): Promise<void>
  fail(
    messageId: string,
    leaseId: string,
    retryable: boolean,
    code: string,
    message: string
  ): Promise<void>
  reply(input: {
    location?: WorktableThreadLocation
    spaceId?: string
    threadId: string
    inReplyTo: string
    to?: string
    responseTo?: string
    authorIdentityId?: string
    deliveryLeaseId?: string
    body: string
    /** Names the thread, if nobody has. */
    title?: string
    idempotencyKey: string
  }): Promise<WorktablePostResult>
  post(input: {
    to?: string
    threadId?: string
    location?: WorktableThreadLocation
    spaceId?: string
    /** Posted as this identity of the agent's, rather than its default. */
    authorIdentityId?: string
    body: string
    /** Names the thread, if nobody has. */
    title?: string
    idempotencyKey: string
  }): Promise<WorktablePostResult>
}

export interface WorktableChannelAccount {
  accountId: string
  enabled: boolean
  server: string
  token: string
  /**
   * Connected with Agent Registration, which Worktable no longer accepts,
   * and not connected again since: there is no token to connect with.
   */
  needsReconnect: boolean
  participantName?: string
  defaultSpaceId?: string
  pendingPairingCode?: string
  /** The Worktable member who approved this connection, where recorded. */
  ownerMemberId?: string
  trustOwnAgents: boolean
  trustAllMembers: boolean
  trustAllAgents: boolean
  /** The `mcp.servers` entry with this Worktable's tools. */
  mcpServer: string
}
