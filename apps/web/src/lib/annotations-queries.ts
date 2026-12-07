import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Annotation, AnnotationCategory, AnnotationTarget, Reaction } from "@worktable/types";
import { createAnnotation, listAnnotations, reactToAnnotation, replyAnnotation, resolveAnnotation, reopenAnnotation } from "./annotations-api";
import { spaceReadMark, spaceValidatedLive, trackSpaceRead } from "./space-observation";

export const annotationQueryKeys = {
  doc: (spaceId: string, docPath: string, includeResolved = false) => ["annotations", spaceId, docPath, includeResolved] as const,
  // The "@widget" segment keeps widget keys from colliding with any docPath,
  // while still sitting under the ["annotations", spaceId] prefix that the WS
  // subscription and mutations invalidate.
  widget: (spaceId: string, widgetId: string, includeResolved = false) => ["annotations", spaceId, "@widget", widgetId, includeResolved] as const,
  space: (spaceId: string) => ["annotations", spaceId, "@space"] as const,
};

export interface AttentionSignal {
  /** Exact open count — the server's filtered total, immune to pagination. */
  count: number;
  /** Doc path of the newest matching annotation, for deep-linking to a doc. */
  newestDocPath: string | null;
  /** Widget id of the newest matching annotation, for deep-linking to an HTML doc. */
  newestWidgetId: string | null;
}

/**
 * Open instruction count for Space Home. Counting happens on the server
 * (filtered `total` with limit=1), so the chip stays exact no matter how many
 * open annotations a space accumulates.
 */
export function useSpaceAttention(spaceId: string) {
  return useQuery(
    queryOptions({
      queryKey: annotationQueryKeys.space(spaceId),
      queryFn: async (): Promise<{ instructions: AttentionSignal }> => {
        const result = await listAnnotations(spaceId, { category: ["instruction"], limit: 1 });
        const target = result.annotations[0]?.target;
        const isObject = target && typeof target === "object";
        return {
          instructions: {
            count: result.total,
            newestDocPath:
              isObject && "docPath" in target
                ? (target as { docPath: string }).docPath
                : null,
            newestWidgetId:
              isObject && "widgetId" in target
                ? (target as { widgetId: string }).widgetId
                : null,
          },
        };
      },
    })
  );
}

/**
 * A document's annotations stay current while the Space's socket is live:
 * every annotation write reaches it as annotation_update, and a reconnect
 * marks them stale. A read counts only if it began on the live socket; one
 * that began before the subscription could miss a write in between.
 * Without the socket, opening the document reads them.
 */
function liveAnnotationRead(
  spaceId: string,
  queryKey: readonly unknown[],
  read: () => ReturnType<typeof listAnnotations>
) {
  const key = `annotations\0${JSON.stringify(queryKey)}`;
  return {
    queryFn: () => trackSpaceRead(spaceId, key, read),
    staleTime: () => {
      const mark = spaceReadMark(key);
      return mark && spaceValidatedLive(spaceId, mark) ? Infinity : 0;
    },
  };
}

export function annotationQueryOptions(spaceId: string, docPath: string, includeResolved = false) {
  const queryKey = annotationQueryKeys.doc(spaceId, docPath, includeResolved);
  return queryOptions({
    queryKey,
    ...liveAnnotationRead(spaceId, queryKey, () =>
      listAnnotations(spaceId, { docPath, includeResolved })
    ),
  });
}

export function useDocAnnotations(spaceId: string, docPath: string, includeResolved = false) {
  return useQuery(annotationQueryOptions(spaceId, docPath, includeResolved));
}

export function widgetAnnotationQueryOptions(spaceId: string, widgetId: string, includeResolved = false) {
  const queryKey = annotationQueryKeys.widget(spaceId, widgetId, includeResolved);
  return queryOptions({
    queryKey,
    ...liveAnnotationRead(spaceId, queryKey, () =>
      listAnnotations(spaceId, { widgetId, includeResolved })
    ),
  });
}

/**
 * HTML doc (widget) annotations. Modeled on {@link useDocAnnotations}: it stays
 * enabled so the floating button's open-count badge stays live even while the
 * panel is closed. `includeResolved` defaults to true because the panel toggles
 * resolved visibility client-side (as the doc route does).
 */
export function useWidgetAnnotations(spaceId: string, widgetId: string, includeResolved = true) {
  return useQuery(widgetAnnotationQueryOptions(spaceId, widgetId, includeResolved));
}

/** Shared mutation set — reply/resolve/reopen are target-agnostic; create takes
 *  a caller-supplied target (block for docs, `{type:"widget"}` for HTML docs). */
function useAnnotationMutationsForKey(spaceId: string, invalidateKey: readonly unknown[]) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: invalidateKey });

  return {
    create: useMutation({
      mutationFn: (input: { target: AnnotationTarget; category: AnnotationCategory; body: string; to?: string[]; idempotencyKey?: string }) => createAnnotation(spaceId, input),
      onSuccess: invalidate,
    }),
    reply: useMutation({
      mutationFn: (input: { annotationId: string; body: string }) => replyAnnotation(spaceId, input.annotationId, input.body),
      onSuccess: invalidate,
    }),
    resolve: useMutation({
      mutationFn: (input: { annotationId: string; reason?: string }) => resolveAnnotation(spaceId, input.annotationId, input.reason),
      onSuccess: invalidate,
    }),
    reopen: useMutation({
      mutationFn: (annotationId: string) => reopenAnnotation(spaceId, annotationId),
      onSuccess: invalidate,
    }),
  };
}

export function useAnnotationMutations(spaceId: string, docPath: string) {
  return useAnnotationMutationsForKey(spaceId, ["annotations", spaceId, docPath]);
}

export function useWidgetAnnotationMutations(spaceId: string, widgetId: string) {
  // Prefix key (no includeResolved) so both the open and include-resolved
  // widget queries invalidate after a mutation.
  return useAnnotationMutationsForKey(spaceId, ["annotations", spaceId, "@widget", widgetId]);
}

type AnnotationPage = { annotations: Annotation[]; total: number; nextOffset?: number };

/** Every cached list in the Space that shows this comment, with it changed. */
function patchCachedComment(
  queryClient: ReturnType<typeof useQueryClient>,
  spaceId: string,
  annotationId: string,
  change: (annotation: Annotation) => Annotation
) {
  queryClient.setQueriesData<AnnotationPage>({ queryKey: ["annotations", spaceId] }, (current) =>
    current && Array.isArray(current.annotations) && current.annotations.some((candidate) => candidate.id === annotationId)
      ? { ...current, annotations: current.annotations.map((candidate) => (candidate.id === annotationId ? change(candidate) : candidate)) }
      : current
  );
}

/** The reactions on the comment itself, or on one of its replies. */
function reactionsOn(annotation: Annotation, messageId?: string): Reaction[] | undefined {
  return messageId ? annotation.thread.find((message) => message.id === messageId)?.reactions : annotation.reactions;
}

/** The comment with these reactions on that message, and nothing else of it changed. */
function withReactionsOn(annotation: Annotation, messageId: string | undefined, reactions: Reaction[] | undefined): Annotation {
  const set = <T extends { reactions?: Reaction[] }>(item: T): T => {
    const next = { ...item };
    if (reactions) next.reactions = reactions;
    else delete next.reactions;
    return next;
  };
  return messageId
    ? { ...annotation, thread: annotation.thread.map((message) => (message.id === messageId ? set(message) : message)) }
    : set(annotation);
}

/**
 * Each comment message being reacted to: the newest reaction sent, how many
 * are still on their way, and its reactions as the server last confirmed
 * them. Answers can come back in any order, so only the newest is shown,
 * and a failure goes back to what the server confirmed, never to a state
 * another reaction only showed.
 */
const reactionTracks = new Map<
  string,
  { newest: number; inFlight: number; confirmed: Reaction[] | undefined; newestFailed: boolean }
>();
let reactionCount = 0;

export function useCommentReaction(spaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      annotationId: string;
      messageId?: string;
      emoji: string;
      remove: boolean;
      /** That message's reactions before, and as shown until the server answers. */
      previous: Reaction[] | undefined;
      optimistic: Reaction[] | undefined;
    }) =>
      reactToAnnotation(spaceId, input.annotationId, { emoji: input.emoji, remove: input.remove, ...(input.messageId ? { messageId: input.messageId } : {}) }),
    onMutate: async (input) => {
      const key = `${input.annotationId}:${input.messageId ?? ""}`;
      const track = reactionTracks.get(key) ?? { newest: 0, inFlight: 0, confirmed: input.previous, newestFailed: false };
      const sent = ++reactionCount;
      track.newest = sent;
      track.newestFailed = false;
      track.inFlight += 1;
      reactionTracks.set(key, track);
      await queryClient.cancelQueries({ queryKey: ["annotations", spaceId] });
      patchCachedComment(queryClient, spaceId, input.annotationId, (annotation) => withReactionsOn(annotation, input.messageId, input.optimistic));
      return { sent, key };
    },
    // The newest failed: back to what the server last confirmed.
    onError: (_error, input, context) => {
      const track = context && reactionTracks.get(context.key);
      if (!track || track.newest !== context.sent) return;
      track.newestFailed = true;
      patchCachedComment(queryClient, spaceId, input.annotationId, (annotation) =>
        withReactionsOn(annotation, input.messageId, track.confirmed)
      );
    },
    // A later reaction's answer holds this one's too; once the newest has
    // failed, an earlier one that succeeds is what the server holds.
    onSuccess: (result, input, context) => {
      const track = context && reactionTracks.get(context.key);
      if (!track) return;
      track.confirmed = reactionsOn(result.annotation, input.messageId);
      if (track.newest !== context.sent && !track.newestFailed) return;
      patchCachedComment(queryClient, spaceId, input.annotationId, (annotation) =>
        withReactionsOn(annotation, input.messageId, track.confirmed)
      );
    },
    onSettled: (_result, _error, _input, context) => {
      const track = context && reactionTracks.get(context.key);
      if (!track) return;
      track.inFlight -= 1;
      if (track.inFlight === 0) reactionTracks.delete(context.key);
    },
  });
}
