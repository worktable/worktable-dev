// A Space shared by link, as the person who shares it sees it. Only they
// read these shapes; what guests and Cloud exchange is hosted-contract's.

/** Someone who joined, or waits to be let in. */
export interface SharedSpaceGuest {
  id: string
  name: string
  email?: string
  status: "waiting" | "joined"
  /** When they joined, or asked to. */
  since: string
  lastSeenAt?: string
  /** Their agent that answers in the Space. */
  agent: string | null
}

export interface SpaceSharing {
  share: {
    /** Null while this Worktable isn't connected to Cloud. */
    link: string | null
    createdAt: string
    /** The owner's agent that answers guests, by participant id. */
    answers: string | null
    /** Whoever waits first. */
    guests: SharedSpaceGuest[]
  } | null
  /** The owner's agents that could answer, those that answer by themselves first. */
  agents: { id: string; name: string; alwaysOn: boolean }[]
  /** What guests call the owner, or null until they say. */
  ownerName: string | null
}

/** Everything in a Space that a guest can open. */
export interface SharedSpaceContents {
  items: { kind: "doc" | "file"; path: string; title: string }[]
  collections: { id: string; name: string; count: number }[]
  threads: { id: string; title: string }[]
  comments: number
  archived: number
  /** Links and pictures in Docs that lead nowhere, such as what a move left. */
  broken: { path: string; title: string; target: string }[]
}

/** The shared Spaces, for the sidebar and Space pages. */
export interface SharedSpacesSummary {
  /** Whether a Space can be shared from here now. */
  available: boolean
  /** Space ids, with who is in and how many people wait to be let in. */
  spaces: Record<
    string,
    { waiting: number; guests: Pick<SharedSpaceGuest, "id" | "name">[] }
  >
}
