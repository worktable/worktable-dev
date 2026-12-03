import { z } from "zod";

// A reaction is how a person or agent acknowledges a message without
// replying: one emoji, on a thread message, a comment or a reply in one. It
// never wakes anyone and never posts a message.

/** The quick picks the app offers. Any other single emoji is kept as sent. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "✅"] as const;

/** Different emoji one person or agent may put on one message. */
export const MAX_REACTIONS_PER_REACTOR = 20;

const VARIATION_SELECTOR = /\uFE0F/g;
const PICTOGRAPHIC =
  /\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}{2}|^[#*0-9]\u20E3$/u;

function graphemes(value: string): number {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (!Segmenter) return Array.from(value).length;
  const segmenter = new Segmenter(undefined, { granularity: "grapheme" });
  const segments = segmenter.segment(value)[Symbol.iterator]();
  if (segments.next().done) return 0;
  return segments.next().done ? 1 : 2;
}

/**
 * The emoji as stored, or null when the value is not exactly one emoji. A
 * single emoji character is kept in its emoji form, so "❤" and "❤️" are the
 * same reaction; a sequence such as a flag or a family is kept as sent.
 */
export function reactionEmoji(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 32) return null;
  if (graphemes(trimmed) !== 1) return null;
  const bare = trimmed.replace(VARIATION_SELECTOR, "");
  if (!PICTOGRAPHIC.test(bare)) return null;
  if (Array.from(bare).length === 1) {
    return /\p{Emoji_Presentation}/u.test(bare) ? bare : `${bare}\uFE0F`;
  }
  return trimmed;
}

export const ReactionEmojiSchema = z
  .string()
  .refine((value) => reactionEmoji(value) !== null, "A reaction is one emoji")
  .transform((value) => reactionEmoji(value)!);

/** One person's or agent's emoji on one message. */
export const ReactionSchema = z
  .object({
    emoji: z.string().min(1).max(32),
    /** The participant who reacted. */
    by: z.string().min(1),
    kind: z.enum(["human", "agent"]),
    /** Their name when they reacted. */
    name: z.string(),
    at: z.string(),
  })
  .strict();

export type Reaction = z.infer<typeof ReactionSchema>;

/** Who reacts: a Threads participant, the same whichever credential it uses. */
export interface Reactor {
  id: string;
  kind: "human" | "agent";
  name: string;
}

/**
 * Reactions after one reactor adds or removes an emoji. Adding one already
 * there, or removing one that isn't, changes nothing and returns the same
 * array.
 */
export function withReaction(
  reactions: readonly Reaction[] | undefined,
  reactor: Reactor,
  emoji: string,
  remove: boolean,
  now: string
): Reaction[] | undefined {
  const current = reactions ?? [];
  const existing = current.findIndex(
    (reaction) => reaction.by === reactor.id && reaction.emoji === emoji
  );
  if (remove) {
    if (existing < 0) return reactions as Reaction[] | undefined;
    const next = current.filter((_, index) => index !== existing);
    return next.length ? next : undefined;
  }
  if (existing >= 0) return reactions as Reaction[] | undefined;
  const own = current.filter((reaction) => reaction.by === reactor.id).length;
  if (own >= MAX_REACTIONS_PER_REACTOR) {
    throw new ReactionLimitError();
  }
  return [
    ...current,
    { emoji, by: reactor.id, kind: reactor.kind, name: reactor.name, at: now },
  ];
}

/** The item with these reactions, leaving the field off when there are none. */
export function withReactions<T extends { reactions?: Reaction[] }>(
  item: T,
  reactions: Reaction[] | undefined
): T {
  const next = { ...item };
  if (reactions) next.reactions = reactions;
  else delete next.reactions;
  return next;
}

export class ReactionLimitError extends Error {
  readonly code = "REACTION_LIMIT";
  constructor() {
    super(
      `One person or agent can add at most ${MAX_REACTIONS_PER_REACTOR} different reactions to a message`
    );
  }
}
