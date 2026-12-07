import { z } from "zod";
import {
  HTML_ELEMENT_ATTRIBUTES,
  HTML_ELEMENT_CONTEXT_LENGTH,
  HTML_ELEMENT_QUOTE_LENGTH,
  type HtmlElement,
} from "./html-element";
import type { Reaction } from "./reactions";

export const AnnotationCategorySchema = z.enum(["comment", "instruction"]);

export const AnnotationStatusSchema = z.enum(["open", "resolved"]);

export const AnnotationAuthorSchema = z.object({
  type: z.enum(["user", "agent", "system"]),
  id: z.string(),
  name: z.string().optional(),
});

/** An element of an HTML Doc's page, as a comment keeps it: see HtmlElement. */
export const HtmlElementSchema: z.ZodType<HtmlElement> = z.object({
  tag: z.string().min(1).max(40),
  id: z.string().min(1).max(200).optional(),
  classes: z.array(z.string().min(1).max(80)).max(6).optional(),
  // As many as the page's runtime keeps: finding the element again compares
  // each with every element of its kind.
  attrs: z
    .record(z.string().max(40), z.string().max(160))
    .refine((attrs) => Object.keys(attrs).length <= HTML_ELEMENT_ATTRIBUTES, {
      message: `At most ${HTML_ELEMENT_ATTRIBUTES} attributes`,
    })
    .optional(),
  before: z.string().max(HTML_ELEMENT_CONTEXT_LENGTH).optional(),
  after: z.string().max(HTML_ELEMENT_CONTEXT_LENGTH).optional(),
  heading: z.string().max(120).optional(),
  path: z.string().min(1).max(600),
  html: z.string().max(300).optional(),
  pin: z.number().min(0).max(1).optional(),
});

/**
 * The words a comment was made on, with the text either side, once edits
 * have moved it to other words: what was commented on, as against what is
 * there now.
 */
export const AnnotationOriginalPassageSchema = z.object({
  quote: z.string().min(1),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
});

export const AnnotationTargetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("doc"),
    docPath: z.string().min(1),
    // A passage of a Doc without block ids, such as a Markdown file, found
    // again by findPassage. Readers that don't know passages still show the
    // comment as one on the whole Doc.
    quote: z.string().min(1).optional(),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    original: AnnotationOriginalPassageSchema.optional(),
    /** An edit removed its words: it is about no text now, wherever they reappear. */
    removed: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("block"),
    docPath: z.string().min(1),
    blockId: z.string().min(1),
    blockType: z.string().optional(),
    quote: z.string().optional(),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    blockTextHash: z.string().optional(),
    original: AnnotationOriginalPassageSchema.optional(),
    /** An edit removed its words: it is about no text now, wherever they reappear. */
    removed: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("text"),
    docPath: z.string().min(1),
    blockId: z.string().min(1),
    start: z.number().int().nonnegative().optional(),
    end: z.number().int().nonnegative().optional(),
    quote: z.string().optional(),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    original: AnnotationOriginalPassageSchema.optional(),
    /** An edit removed its words: it is about no text now, wherever they reappear. */
    removed: z.boolean().optional(),
  }),
  z.object({
    // An HTML doc (widget), by its id (slash-joined segments, like the
    // storage id), or one element of its page: the page's runtime describes
    // the element from inside the sandboxed frame. Readers that don't know
    // elements still show the comment as one on the whole HTML doc.
    type: z.literal("widget"),
    widgetId: z.string().min(1),
    /** The element's text, as a passage's quote is the selected text. */
    quote: z.string().min(1).max(HTML_ELEMENT_QUOTE_LENGTH).optional(),
    element: HtmlElementSchema.optional(),
  }),
  z.object({
    type: z.literal("view"),
    viewId: z.string().min(1),
    blockId: z.string().optional(),
  }),
  z.object({
    type: z.literal("list"),
    listId: z.string().min(1),
    itemId: z.string().optional(),
  }),
  z.object({
    type: z.literal("space"),
  }),
]);

/**
 * A reaction on a comment or reply: the same shape as ReactionSchema, stated
 * here so the app's comment code doesn't load the threads' reaction module
 * (each would otherwise share a chunk of its own).
 */
const CommentReactionSchema = z
  .object({
    emoji: z.string().min(1).max(32),
    by: z.string().min(1),
    kind: z.enum(["human", "agent"]),
    name: z.string(),
    at: z.string(),
  })
  .strict() satisfies z.ZodType<Reaction>;

export const AnnotationMessageSchema = z.object({
  id: z.string(),
  author: AnnotationAuthorSchema,
  body: z.string(),
  createdAt: z.string(),
  idempotencyKey: z.string().optional(),
  reactions: z.array(CommentReactionSchema).optional(),
  /** The replier, as a Threads participant, for replies written since it was kept. */
  by: z.string().min(1).optional(),
  /**
   * The earlier message on the comment this reply answers (the comment's own
   * id for the comment), and its author, who is told of the reply. Absent
   * when the reply asks that author already, or answers nobody else.
   */
  answers: z
    .object({
      messageId: z.string().min(1),
      to: z.object({
        id: z.string().min(1),
        kind: z.enum(["human", "agent"]),
        name: z.string(),
      }),
    })
    .optional(),
});

export const AnnotationRequestStatusSchema = z.enum(["open", "replied", "withdrawn"]);

/**
 * Someone a comment is sent to, as a Threads participant: the same person or
 * agent whichever credential it uses.
 */
export const AnnotationRecipientSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["human", "agent"]),
  name: z.string(),
});

/**
 * A comment waiting on one person or agent. A reply from them closes it as
 * replied; the comment itself stays open until someone resolves it. A later
 * reply from someone else asks again, as a new request.
 */
export const AnnotationRequestSchema = z.object({
  id: z.string().min(1),
  to: AnnotationRecipientSchema,
  status: AnnotationRequestStatusSchema,
  createdAt: z.string(),
  closedAt: z.string().optional(),
  /** The reply that closed it. */
  replyId: z.string().optional(),
  /** The reply that asked; absent when the comment itself did. */
  requestedIn: z.string().optional(),
  /**
   * Set when a person wrote the asking text in the app: a short hash of it,
   * so agents are shown those words only while they are unchanged.
   */
  textHash: z.string().optional(),
  /**
   * When the recipient was shown it and when it opened it, as this server
   * knows. Added to responses; never kept in the comment's file.
   */
  deliveredAt: z.string().optional(),
  readAt: z.string().optional(),
});

/** The version that put a commented passage in the Doc, and its author. */
export const AnnotationPassageAuthorSchema = z.object({
  by: z.string().min(1),
  kind: z.enum(["person", "agent"]),
  versionId: z.string().min(1),
  at: z.string(),
});

export const AnnotationSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  target: AnnotationTargetSchema,
  category: AnnotationCategorySchema,
  status: AnnotationStatusSchema.default("open"),
  title: z.string().optional(),
  body: z.string(),
  author: AnnotationAuthorSchema,
  labels: z.array(z.string()).default([]),
  thread: z.array(AnnotationMessageSchema).default([]),
  resolution: z
    .object({
      resolvedAt: z.string(),
      resolvedBy: z.string(),
      reason: z.string().optional(),
      status: AnnotationStatusSchema,
    })
    .optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string().optional(),
  idempotencyKey: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  /** Who the comment is sent to; absent when it is sent to nobody. */
  requests: z.array(AnnotationRequestSchema).optional(),
  /** Who wrote the text it is about, when it was sent to someone. */
  passageAuthor: AnnotationPassageAuthorSchema.optional(),
  /** Emoji on the comment itself; a reply's are on the reply. */
  reactions: z.array(CommentReactionSchema).optional(),
});

/**
 * Where a comment was sent as part of a batch: the thread message that asks
 * the recipient about it, in the comment's Space. The message is the only ask;
 * the comment holds no request of its own for it.
 */
export const AnnotationSentToSchema = z.object({
  threadId: z.string().min(1),
  messageId: z.string().min(1),
  to: AnnotationRecipientSchema,
  at: z.string(),
  /** How far the recipient has got, from the thread. Added to responses; never kept. */
  state: z.enum(["queued", "working", "receiving", "replied", "failed"]).optional(),
});
export type AnnotationSentTo = z.infer<typeof AnnotationSentToSchema>;

export const AnnotationFileSchema = z.object({
  type: z.literal("worktable.annotations"),
  version: z.literal(1),
  spaceId: z.string(),
  revision: z.string(),
  updatedAt: z.string(),
  annotations: z.array(AnnotationSchema),
});

export type AnnotationCategory = z.infer<typeof AnnotationCategorySchema>;
export type AnnotationStatus = z.infer<typeof AnnotationStatusSchema>;
export type AnnotationAuthor = z.infer<typeof AnnotationAuthorSchema>;
export type AnnotationTarget = z.infer<typeof AnnotationTargetSchema>;
export type AnnotationOriginalPassage = z.infer<typeof AnnotationOriginalPassageSchema>;
export type AnnotationMessage = z.infer<typeof AnnotationMessageSchema>;
export type AnnotationRecipient = z.infer<typeof AnnotationRecipientSchema>;
export type AnnotationRequest = z.infer<typeof AnnotationRequestSchema>;
export type AnnotationRequestStatus = z.infer<typeof AnnotationRequestStatusSchema>;
export type Annotation = z.infer<typeof AnnotationSchema>;
export type AnnotationFile = z.infer<typeof AnnotationFileSchema>;

export interface AnnotationContext {
  targetExists: boolean;
  selectorMatch: "exact" | "fuzzy" | "stale" | "missing";
  docPath?: string;
  block?: unknown;
  beforeBlocks?: unknown[];
  afterBlocks?: unknown[];
  excerpt?: string;
  /**
   * For a passage in a Markdown file or an element of an HTML Doc: the
   * source lines it spans, from 1.
   */
  startLine?: number;
  endLine?: number;
  /**
   * For an element that is not in an HTML Doc's page as written, because it
   * was removed or a script draws it: the nearest thing around it that is,
   * which the lines and excerpt then show.
   */
  container?: string;
}
